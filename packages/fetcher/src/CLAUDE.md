# Fetcher internals

One run, `runOnce` in [run.ts](./run.ts): `api.checkApi()` → `runAllSites` ([scraper.ts](./scraper.ts), `config.scrapeWorkers` in parallel, a `serialEntries` board's entries one after another in one slot) → per site `scrapeSite` → the handler's list source ([list-source.ts](./list-source.ts): `page`, `interactive` or `feed`; a page one is `extractPageContent` in [list-page.ts](./list-page.ts) → `handler.applyFilters?` → the interactive `extract` or `pageExtractor` (in-page) → `handler.parseListPageLinks?`) → `uniquePostingUrls` (an apply form or a Workable agent feed read as its posting) → `api.filterLinks` (the API claims the unseen links) → the handler's detail source (`browser`: `forEachPageParallel`, [detail-pool.ts](./detail-pool.ts); `http`; `cached`; `none`) → `factsFromPage` (the handler's parse hooks) → `api.submitJob`. At the end: `recordRun` (site health), the second look at notified LinkedIn postings ([recheck.ts](./recheck.ts)), and the login/bot walls, which the fetcher reports itself.

This file holds the reasons the code cannot state: launch, stealth, CDP bounds, tabs and focus. Per-board parsing is in [handlers/CLAUDE.md](./handlers/CLAUDE.md), the ATS reader in [ats/CLAUDE.md](./ats/CLAUDE.md).

The browser code is split by what each file owns, and [browser.ts](./browser.ts) only re-exports it for the scripts and the e2e suite:

- [cdp-endpoint.ts](./cdp-endpoint.ts): the endpoint of each browser, its launch through the sidecar, the host/port caches and the `.postingwatch-cdp` record.
- [window-placement.ts](./window-placement.ts): where a window opens, per OS and compositor.
- [browser-container.ts](./browser-container.ts): `BROWSER_CONTAINER`, the Docker container the browsers run in instead, its image and its neko tab.
- [tab.ts](./tab.ts): one tab's lifecycle, `openTab` (a target and its connection, retried as one), the isolated world (`getIsolatedContextId`, `evaluateIsolated`), the session clear and the tab reset.
- [page-wait.ts](./page-wait.ts): when a loaded page is ready, and the phase budgets.
- [page-verdict.ts](./page-verdict.ts): the wall-then-outage verdict every detail path shares.
- [list-page.ts](./list-page.ts): `extractPageContent` with its handler context, and the search-profile rotation, gated by [search-browser-gate.ts](./search-browser-gate.ts).
- [detail-pool.ts](./detail-pool.ts): `forEachPageParallel`, the tab pool over `runPool` ([pool.ts](./pool.ts)), which the HTTP, cached and site pools in [scraper.ts](./scraper.ts) and the ATS reader share.

## The browser is launched by SeleniumBase, driven by CDP here

[sidecar.py](../../browser-sidecar/sidecar.py), a Python child of the run, launches each browser through SeleniumBase CDP Mode and reports the remote-debugging endpoint to [sidecar.ts](./sidecar.ts). Launch, stealth and profile choice are SeleniumBase's; tabs, extraction, waits and human input stay here over `chrome-remote-interface`, which speaks the same protocol to the same browser, so porting them to Python would buy nothing.

The sidecar dies with the run and takes its browsers with it: `shutdownSidecar` on the way out of a fetch, stdin EOF otherwise, and failing both, a watchdog on the owner's pid — `uv run` can outlive the run holding the pipe open, which left a browser running for minutes. That is also why `pnpm start-browser` and `pnpm open-sites` stay in the foreground while you log in.

Three parts of that differ from the obvious code because of Windows, and `pnpm test:sidecar` or `sidecar.test.ts` checks each:

- **The sidecar is a process tree of its own** (`TREE_SPAWN_OPTIONS`), so the kill `shutdownSidecar` falls back to reaches Python and the browsers rather than only the `uv` wrapper, which is all `proc.kill()` ended on any OS. On POSIX that also puts it out of reach of a Stop or a Ctrl+C, which signal the run's group, so the fetcher passes SIGINT, SIGTERM and SIGHUP on to it (`forwardExitSignals`) and then dies of the signal. Without that, a Stop during a launch left the sidecar to notice through its owner check, which cancelled the launch after Brave had started but before anything had recorded it (code review, 2026-09-29).
- **stdin is read on a thread.** The Windows event loop cannot read a pipe on stdin (cpython #71019): on the VM the sidecar exited 0 the moment it started, before answering anything (2026-09-29). The thread opens its own reader on the descriptor: a daemon thread blocked in `sys.stdin.buffer` makes Python abort at exit (exit 134, Python 3.14, 2026-09-29).
- **The owner is watched through psutil.** `os.kill(pid, 0)` checks a pid on POSIX; on Windows it sends a console Ctrl+C event, and on the VM it succeeded for a dead pid (2026-09-29), so the watch never ended.

Two parts differ because of macOS, both checked on the macOS 15 VM on 2026-10-06, and `pnpm test:sidecar` checks each:

- **Brave starts through [disclaim.py](../../browser-sidecar/disclaim.py)**, which turns into Brave under the same pid and makes it answer for itself in macOS's privacy checks. As a child of Terminal, Brave is charged to Terminal. Every launch then changed Brave's own app at startup, with PostingWatch's flags or none, so macOS refused it with a "Terminal was prevented from modifying apps on your Mac" banner and kept App Management denied for Terminal, which also blocks app updates the user runs from Terminal. The call is the private `responsibility_spawnattrs_setdisclaim`; without it the launch falls back to a plain exec. The main browser's start went from 4.5-9.5 s to 12.7-16.7 s on the VM, which opens windows slowly; a real Mac is unchecked.
- **A browser started with `--no-startup-window` gets its first window from the sidecar**, opened over CDP with `background: true`, because `cdp_util.start` fails on a browser with no tab: its `main_tab` indexes the target list. The macOS search browser starts that way, for the focus (below).

**uv runs under `DEVELOPER_DIR=/var/empty/no-developer-tools` on a Mac without the Command Line Tools** (`getUvEnv` in [uv.ts](./uv.ts)), since the installer no longer brings them. uv runs `install_name_tool` on every CPython it installs (`ensure_dylib_patched`, no check for the tools) and may query `/usr/bin/python3`, and both are Apple's stubs, which open the "Install Command Line Developer Tools" dialog. Probed on the macOS 15.8 VM on 2026-10-15: under a developer folder that does not exist, the stub printed `xcrun: error: missing DEVELOPER_DIR path` and exited 1 with no dialog, while an unset or empty `DEVELOPER_DIR` opened it. uv then warns that it could not patch the install name, which matters only for building native extensions; the sidecar's packages are wheels. `pnpm test:install macos` fails the moment that dialog opens.

The launch call must name the binary: SeleniumBase's own default is Chrome, and the fingerprint defence here is Brave's. An attach to `CHROME_CDP_URL` runs nothing, so a machine with no browser PostingWatch can find still attaches. [browser-binary.ts](./browser-binary.ts) looks for Brave alone, on every OS: one browser everywhere, and the one whose defences the stealth rests on (Alex, 2026-09-29; Chrome, Chromium, Edge and Opera were candidates before). `BROWSER_PATH` replaces the lookup, and a path that names no file stops the launch rather than handing the run to another browser and profile.

Four things about the SeleniumBase call are load-bearing, each read out of its source rather than its docs:

- **`headed=True` is mandatory.** On Linux it otherwise starts an Xvfb virtual display, which would hide the window a `BOT_BYPASS_MODE=manual` challenge has to be solved in.
- **The port is SeleniumBase's to choose.** A port passed alone is discarded for `util.free_port()`, and a host *and* port together mean "attach to that" rather than "launch on that", so `resolveCdpEndpoint` reports back whatever it bound.
- **`findBrowserBinary()` must return an absolute path.** SeleniumBase stats the binary rather than resolving it on PATH.
- **A supplied profile is never deleted** — only a `mkdtemp` one SeleniumBase made itself. It does replace `<profile>/Default/Preferences` with its own defaults on every launch (`Config.__init__` in `cdp_driver/config.py`), so copy a profile you cannot afford to lose, and never write a pref there for the launch to read.

### What the sidecar launches with

SeleniumBase's defaults carry the three flags that matter most here: `--disable-background-timer-throttling`, `--disable-renderer-backgrounding` and `--disable-backgrounding-occluded-windows`. Without them an occluded window's timers are throttled to ~1/min, which stalls hydration in parallel detail tabs, so check they are still in `Config._default_browser_args` after a SeleniumBase upgrade. The sidecar drops one default, `--disable-setuid-sandbox`: without the setuid helper Brave needs user namespaces, which Ubuntu 23.10+ denies it through AppArmor, and every launch on Ubuntu 26.04 aborted with "No usable sandbox!" (found by `pnpm test:install ubuntu`, 2026-10-10). A stop ends the browser's whole process tree (`_stop_browser`): SeleniumBase ends only the pid it started, which for Brave's .deb is `/usr/bin/brave-browser`, a script that does not exec, so every stop left Brave running and the next rotation adopted it, last session and all. `launchVisibleBrowser` adds only what the defaults miss, never `--user-data-dir` or `--remote-debugging-port`, which the sidecar call sets, and its window flags come last so they win on last-flag-wins.

On Windows, Brave learns whether the account's password is blank by signing in with an empty one, once per user-data dir, and Windows logs that as a failed sign-in. Windows 11 locks the account after ten in ten minutes, and the e2e suite's fresh profiles did exactly that in the Windows VM (2026-10-11): the user's own login would have been locked too. The sidecar writes the answer into the profile's `Local State` before each launch (`_answer_blank_password_check`), only when Brave has cached none. SeleniumBase rewrites `Default/Preferences` but leaves `Local State` alone.

### The captcha solver clicks, and that is all it does

`BOT_BYPASS_MODE=auto` sends the challenged tab's target id to the sidecar, which calls SeleniumBase's `tab.solve_captcha()`: a CDP mouse click at a fixed offset, no real cursor, on a Cloudflare Turnstile, reCAPTCHA, Incapsula hCaptcha or Friendly Captcha widget. `handleBotChallenge` reaches it after a navigation; `ctx.solveChallenge` reaches it mid-sweep and passes the tab id that survives a profile rotation rather than the one the sweep started on.

**The solve never takes the foreground.** SeleniumBase calls `tab.bring_to_front()` before clicking reCAPTCHA, hCaptcha and Incapsula, which raises the user's window; the sidecar swaps that for a no-op around the call. Measured 2026-09-20: with the target tab not even the active one, the click still landed (the reCAPTCHA challenge went from `visibility=hidden height=150` to `visibility=visible height=580`). If a future version does need the front, the page will not clear and the manual fallback takes it, so this fails safe.

**A `true` return means "clicked", not "cleared".** Measured 2026-09-20 on `seleniumbase.io/apps/recaptcha`: the click landed, reCAPTCHA answered with an image grid, and `#g-recaptcha-response` stayed empty while a control tab proved the page never passes itself (the Turnstile demo passed on its own, on the first 300ms poll). So `autoResolve` polls the page afterwards and hands a challenge still there to the manual wait, which puts the human on an image grid that is already open. Nothing in SeleniumBase solves image grids.

**The browsers are muted except while a challenge waits** (`withSoundOn` in [anti-bot/sound.ts](./anti-bot/sound.ts)), so the user hears an audio captcha and no page's autoplay. CDP has no tab mute and `--mute-audio` cannot be lifted at runtime, so [audio-extension/](../audio-extension/) holds the state, driven through its own page: its MV3 worker sleeps after ~30 s idle and its CDP target goes with it (checked 2026-10-19). Branded Chrome 137+ ignores `--load-extension` and an attach passes no flags, so there the sound is left as it is.

**A solve is bounded in the sidecar too, at 45 s.** The sidecar runs one command at a time, and a solve on a tab that another extraction had closed never answered. The Node side gave up at 60 s while the sidecar kept waiting, so the search browser's close and relaunch queued behind it and the Google sweep stopped (2026-09-21 11:04, 2026-09-22 17:02). The bound sits under the Node side's so the reply still arrives; `test_sidecar.py` checks the pair.

Profile rotation stays in [list-page.ts](./list-page.ts), over the endpoint caches [cdp-endpoint.ts](./cdp-endpoint.ts) owns, rather than SeleniumBase: Chrome allows one instance per profile dir, so `rotateSearchProfile` closes the live browser and the next resolve launches on the dir it picked.

## The browsers can run in a container

`BROWSER_CONTAINER=nvidia|amd|intel` runs the sidecar and its Brave inside the `postingwatch-browser` container, shown in a browser tab through neko. Measured by hand on 2026-10-21 on an RTX 4050 and a Radeon 680M.

- **The sidecar runs inside the container, through `docker exec -i`,** rather than attaching to a Brave started there, so launch, profile rotation and the captcha solver go through the same code path as on the desktop. Endpoints it reports on 127.0.0.1 reach the host because the container uses `--network host`.
- **No owner pid is passed in container mode.** The container cannot see host pids, so psutil reported the owner gone and the sidecar exited at once.
- **stdin EOF is enough to stop it.** Closing stdin and SIGKILL of the `docker exec` client both made the sidecar stop its browsers.
- **`seccomp=unconfined`:** Docker's default seccomp profile denies the namespaces Brave's own sandbox needs. Unconfined keeps that sandbox on, which beats `--no-sandbox`.
- **The profiles live under `data/container-profiles`, not the host ones.** Brave on the host encrypts cookies with a keyring key the container cannot read, and the container's Brave version may upgrade a profile the host still opens. Each profile keeps its basename there, so rotation keeps its distinct dirs; the browsers start logged out, which Alex accepted.
- **No host window placement applies.** The container has one 1920x1080 screen and openbox maximizes every `postingwatch-*` window, so the monitor seeds, `--ozone-platform=x11` and the window files are skipped.
- **The GPU is reached through ANGLE on Vulkan,** with `--use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist --disable-vulkan-surface` before `--use-gl=angle`. WebGL then read "ANGLE (AMD, Vulkan ... Radeon 680M (RADV))", SeleniumBase's defaults did not override `--enable-features=Vulkan`, and VirtualGL was not needed.
- **Intel goes through its render node like AMD** (vendor 0x8086, Mesa's ANV, already in the image beside RADV), but no Intel GPU was at hand to run it on: only the lookup and the error for a machine without one are checked (2026-10-21).
- **neko runs full ICE, not ICE lite.** Under `NEKO_WEBRTC_ICELITE` the stream stayed at ICE "checking" and never connected, to headless Chromium or to the tab, with or without NAT1TO1 or a muxed port; without it the 1280x720 stream connected at once (2026-10-21).
- **Host networking shares the X server's abstract socket.** A second neko container on the same display `:99` could not start its X server (neko then panics on `/tmp/xf86-input-neko.sock`), so a test container needs its own `DISPLAY`. The container could not open the desktop's own display `:0` (checked the same day).
- **The API checks the machine and builds the image** on a settings save that turns the container on or changes its GPU, and at API start when it is already on ([browser-container-deps.ts](./browser-container-deps.ts), run by the API's `container-build.ts`); the first fetch no longer waits minutes on a silent build.
- **`docker build --progress=plain` streams its lines through `spawn`** to the caller (the dashboard's log, or `debug` in a fetch) instead of buffering them in `execFile`, whose 1 MB default had cut a cold build off and needed a 64 MB `maxBuffer`.
- **The API stops the container when it exits** (SIGINT or SIGTERM, `docker stop --time 10`, which lets supervisord close Brave so its profile is written), whatever the setting, since one can outlive a switch back to off. A killed API leaves it running; the next start reuses it. Checked 2026-10-21: the API exited 2 s after SIGINT and the container read Exited (0).
- **The first real fetch through it** (Google sweep over 3 rotating profiles plus workingnomads.com, NVIDIA) launched and rotated every browser inside, cleared two Cloudflare Turnstile walls with the solver, and the audio extension muted and unmuted the container's Brave around each.

## Stealth is subtraction, not addition

[stealth.ts](./stealth.ts) drives a **real, headful Brave/Opera profile**, which already ships correct, internally consistent fingerprints — WebGL, devices, plugins, `chrome.*`. Overwriting those with JS stubs, which is what an anti-headless shim does, manufactures exactly the inconsistencies modern scorers (reCAPTCHA Enterprise, DataDome) flag automation on. So none of them are touched.

- **Fingerprint defense belongs to Brave's farbling/Shields**, which looks like millions of real users rather than a patched bot.
- **`navigator.webdriver` needs no flag.** CDP Mode attaches no WebDriver at all, so there is nothing to hide: a launched Brave reports `webdriver: false` with no own-property on the `navigator` instance, measured 2026-09-20.
- **One artifact is left to patch.** CDP and extension injection leak own-properties onto the `navigator` *instance*, where real Chrome exposes them via `Navigator.prototype` only. That is the whole shim.
- **The script runs in every frame.** `addScriptToEvaluateOnNewDocument` fires in third-party challenge frames too, and patching globals inside a reCAPTCHA or Turnstile frame breaks it.
- **`tests/e2e/bot-detection.test.ts` re-checks both browsers.** BotD 2.0 finds no bot, and FingerprintJS reads the two as different devices through farbled canvas and audio, which Chromium renders alike and so fails.
- **WebGL was null in both browsers until 2026-10-03.** `/usr/bin/brave` puts `~/.config/brave-flags.conf` ahead of our flags, and Omarchy's `--use-gl=desktop` leaves a Wayland browser no GL context; `cdp-endpoint.ts` now passes `--use-gl=angle` last, which wins (WebGL 2 on the real GPU). whoishiring.io's map threw without it and the site rendered nothing. The same file also loads Omarchy's extensions into a browser that loads none of its own. BotD's other two failed sources are normal: Brave removes `navigator.connection`, and `window.process` exists only in Electron.

## An unbounded CDP evaluate stalls the whole run

A renderer stuck in a loop answers no `Runtime.evaluate` at all, and every readiness poll here is `while (Date.now() < deadline) { await evaluate(...) }`, a loop that cannot re-check its deadline while one await hangs. Measured 2026-09-20: a run stopped dead on a LinkedIn `/jobs/view/` tab stuck loading, and the idle fetcher never reached `declareFetchState` ([run.ts](./run.ts)), so the four login walls it hit never reached Telegram. So `evaluateIsolated` ([tab.ts](./tab.ts)) carries `EVALUATE_TIMEOUT_MS` itself, over its world lookup as well as the call (a review on 2026-10-02 found the lookup's `Page.getFrameTree` unbounded), every raw `Runtime.evaluate` helper is wrapped in it, and callers that need a tighter bound wrap their own on top.

**Bounding them one at a time does not hold, so `forEachPageParallel` also bounds the whole attempt.** Measured 2026-09-21 against the e2e fixture below: one posting hit three unbounded awaits in a single load — `Page.navigate` (a navigation commits on response headers, so a silent server never returns it), then both raw evaluates in `waitForDomStable`, then `handleBotChallenge` after it. Each bound moved the hang to the next await rather than ending it. The phase budgets are the backstop over all of them; the inner bounds stay because they keep the common case fast and name the step in the log.

`listTargets` is the same story on the teardown path: every `/json/list` read goes through it, because Node's HTTP client has no default timeout and a browser that accepts the socket and answers nothing would hang `closeAllTabs` — which runs in a `finally`, after the postings are already fetched.

**Each phase's budget is a sum of what it wraps, not a round number**, and the attempt is bounded in three of them rather than one — load, challenge, extract — because one term is a human. `BOT_MANUAL_TIMEOUT_MS` is how long a manual captcha solve may take, and folding it into a single budget bought every ordinary posting a wait nobody was going to use: a wedged tab then took 165s to spot rather than the load phase's 65s. The challenge budget is spent only when a challenge is actually on the page.

A timeout in **any** phase still closes the tab, the challenge one included. An unsolved captcha does not reach that: `manualResolve` returns false inside its own budget, the page stays a challenge page, and `detectBotWall` marks the posting walled the ordinary way. Blowing the challenge budget means something stopped answering, which is the same verdict as anywhere else.

Two rules follow, both load-bearing:

- **A tab that blew a long bound is wedged, not slow**, so it is closed rather than handed the next URL — a renderer that stopped answering never starts again, and reusing it spends the bound once per remaining URL. Only the navigate and attempt bounds mean this; a 5s extract timeout is a slow page.
- **A worker whose tab is dropped opens another** and keeps draining the queue, or the last worker's exit would strand every URL left.

`pnpm test:e2e` re-checks it: the fixture server serves one posting that never answers and one that commits, then blocks its renderer mid-stream, and the test asserts the run reaches `schedulerDone`.

## A running browser has to be findable, or a run can never recover

SeleniumBase picks the debugging port, so a live browser's address exists only in the memory of the process that launched it. Lose that and there is no way back: Chrome refuses a second instance on a profile dir another one holds, so the relaunch fails however often it is retried. Measured 2026-09-21 — one `WebSocket is not open: readyState 3` on a detail page made `scrapeSite` drop the cached endpoint, and the run spent the rest of its life asking for launches that could not succeed, on a browser sitting healthy at a port nothing remembered. Every later run then failed at startup the same way.

So `launchVisibleBrowser` writes `<profile>/.postingwatch-cdp` after a launch, and both resolvers probe it before launching. A stale record costs one refused probe and then an ordinary launch, so nothing has to clean it up. Only PostingWatch writes that file, which is what keeps the rule above — never adopt a browser SeleniumBase did not launch — intact.

Two things make this worse than a single failed launch, and both are why the symptom is "the whole run stopped":

- **The sidecar reads one command at a time.** `_read_commands` awaits each `_dispatch`, so a launch blocked inside `cdp_util.start()` holds up every later command — the search browser's launch included. One impossible launch stalls everything, which is how a detail-page socket error ended a run that still had 30 sites to go.
- **`closeAllTabs` resolves the endpoint too**, from `runAllSites`' `finally`. So a cleared cache takes the run down after the postings are fetched, not when the error happened.

## A list page always opens its own tab

Adopting an open tab with the same origin and path let parallel site workers share one: all four Indeed searches use `/jobs`, so on 2026-09-23 two of them read one result page and the W-8BEN and Deel searches were never read at all. Whichever finished first closed the tab under the other's captcha solve, which is the hang in the solver section above. The e2e suite forces that overlap (`tests/e2e/scenarios/indeed.ts`).

## A tab reset closes tabs even when it cannot open the blank one

`resetTabsAt` opens a blank tab before closing the rest, so the browser is never momentarily tabless and exiting. The close sits in a `finally` because `withTimeout` does not cancel: an open that ran past its bound still lands its tab a moment later, and a reset that then closed nothing added one tab per cycle. `BLANK_TAB_BUDGET_MS` is held above `newBackgroundTab`'s own worst case for the same reason. With no blank at all the oldest page stays open, since closing the last one exits the browser. A search-browser page closes only its own tab, through `closeTabKeepingBrowser`, which opens a blank first when that tab is the last.

## Sites share the search browser

From 2026-10-14 LinkedIn's guest search runs on the search browser beside the Google sweep (`useSearchBrowser`), as a trial: on the main browser about 1 search in 4 was bounced to LinkedIn's homepage from 2026-10-12. With three sites read at a time, the two collided in three ways, each pinned by an e2e test (`search-browser.test.ts`, `search-browser-shared*.test.ts`):

- **A tab reset per page closed the other site's tab.** The reset now runs once per launch, in `resolveSearchCdpEndpoint`, and a page closes only its own tab.
- **A mid-sweep rotation relaunches the browser and kills every tab.** `SearchBrowserGate` makes a rotation wait for the other pages to finish (LinkedIn's read is ~25 s) and holds new pages back until the relaunch is done. Reloading a killed page on the new profile was rejected: it loses an interactive page's progress and sends the site a second search.
- **Both sites resolved the endpoint at once and launched two browsers on one profile.** The launch is shared.

## Every launch starts with one blank tab

With the Preferences SeleniumBase writes, Brave reopens the last session's tabs at launch. A rotation relaunches a search profile mid-sweep with no tab reset, so by 2026-09-24 each search profile came back with every tab it last held, two more per use (eight on one), and each restored results page sent its Google query again. `launchVisibleBrowser` therefore deletes `Default/Sessions` before every launch, the main browser's included, and `pnpm start-browser` opens one blank tab; no pref can stop the restore, because the launch replaces the Preferences file (above). Persistent cookies, history and cache stay, so a search profile keeps its age. Session cookies do not: measured 2026-09-27, workatastartup's `_bf_session_key` was gone after a relaunch, so a login held in one ends with the browser. `tests/e2e/search-browser.test.ts` rotates back onto a real profile, and `cdp-endpoint.test.ts` checks the main browser's launch.

## Background tabs are throttled, and that reads as a broken page

Chrome throttles timers, RAF and paint in background tabs. Under parallel detail fetches an SPA then serves skeleton HTML: the description never hydrates and the scraper sees ~1300 chars of chrome, which fails the downstream length and language checks. `installStealth` therefore makes every tab report foreground, focused and visible (`Emulation.setFocusEmulationEnabled`, `Page.setWebLifecycleState`), so parallel tabs hydrate at full speed and none needs fronting. Both calls fail silently on older Chromium builds.

## Bot walls: one verdict, read the same way everywhere

`detectBotWall` ([anti-bot/bot-bypass.ts](./anti-bot/bot-bypass.ts)) is the single verdict, and the list path, the detail path and the challenge dispatcher all feed it the same `readPageSignals` probe (text with frame lines, title, landed URL, HTTP status), so a page walled in one place is walled everywhere. The detail path used to judge the text it extracts, which has forms and labels stripped, while the dispatcher read the whole page.

- **The kind decides what a run does.** A `challenge` gets the solver, the manual wait and the retries. A `block` has nothing to solve, so it gets none of them and drops as `bot-block`: before kinds, recognizing sqlink.com's Cloudflare block would have fronted the tab for a minute per posting, three postings a day.
- **A status never makes a wall alone.** It only lets a single phrase count: Greenhouse's outage page answers 503 and is not a wall, and an empty page answering 429 stays an empty page.
- **Measured 2026-09-29.** Of the store's 7,178 pages the verdict flags the 37 walls (33 sqlink.com Cloudflare blocks, Akamai, Wordfence, AmbitionBox, a host's reCAPTCHA page) and no posting; the old one flagged none. In the PostingWatch browser (`collectPageSignals` in background tabs of `pnpm start-browser`) it read the Cloudflare, Akamai, Wordfence, AmbitionBox, PerimeterX (walmart.com/blocked) and DataDome (idealista.com) walls by kind, and passed the reCAPTCHA, hCaptcha and Turnstile demo forms.
- **Markers for vendors not met yet** (Imperva, Sucuri, Vercel, AWS WAF's 405, "pardon our interruption", "blocked by network security") come from Crawl4AI's `antibot_detector.py` tier 1 and from Vercel's and AWS's own docs.

Check a new phrase against the store's page texts before adding it, because a posting it flags is dropped unread: bare `security check` matched 8 stored postings, so the AmbitionBox wall got `quick security check`. The check: `sqlite3 -readonly data/postingwatch.db "select id, status, title from jobs where instr(lower(json_extract(facts, '$.text')), '<phrase>')"`.

Aggregators set `skipTextBlockCheck`, which drops the auth and error *phrase* heuristics only — their SERP snippets carry "join to apply" and similar. The cross-origin auth check and the bot verdict still run.

## A list reached as a detail page is read as a listing

`listedPostings` in [scraper.ts](./scraper.ts): a detail page whose listed URL names no posting (`isSpecificJobUrl` false) and whose HTML links three or more postings, read by the generic handler's `parseListPageLinks`, is a list. Its links go through the same claim and detail fetch as a board's, after the batch that found it, and the page itself is never submitted. Once the budget has taken every posting it links that the API did not already hold, its read is dated in the `list_pages` table (`recordListPages` → `POST /api/list-pages`). Until `LIST_PAGE_RECHECK_DAYS` (3, in core's urls.ts) have passed since that read, `filterLinks` skips it and `GET /api/urls` lists it as known; a fetch that lists it later reads it again and re-dates it. Logged as `scraperListPage`; a failed record logs `scraperWarnListPageNotRecorded` and the site carries on.

- **Why.** On 2026-10-09 the Google sweep surfaced jobvector.de's "13 Full Stack Entwickler Jobs" search page; the model answered `isJob: true` to a page of job cards, relevance called it fullstack and it sat in the geo bucket. The second gap was the sweep's triage, which hands every organic result to detail fetching with no URL check. Only the sweep (and any handler that trusts its links) can hand a list to the detail path: a generic board's own list parse already drops unspecific links.
- **Why the URL rule comes first.** A posting page links "similar jobs" too, often more than three. Its address names it, so a specific URL is never judged by what it links; only a slug-only or category URL is, and two links there is navigation. The unit tests pin both sides of the boundary.
- **Why a JobPosting JSON-LD outranks the links.** Slug-only boards' postings name no id, so from 2026-10-09 to 2026-10-20 they were read as lists, never submitted and re-read every run: 63 euremotejobs.com pages in 3 days (1,318 reads), 31 weworkremotely.com, YC, nofluffjobs, findwork. Every one checked carried a schema.org JobPosting and none of the list pages did. A slug-only posting without one (openai.com/careers) is still read as a list.
- **Why the list page goes on record.** Unrecorded, its claim lapsed with the run: on 2026-10-23, 84 Google list pages (wearedevelopers.com/jobs/, fundacjaadamhadlaw.pl/join-us/) had been read 280 times in two days, and the 976 postings they led to kept 0. Never reading it again would miss postings that appear only on it, so the skip lapses (Alex, 2026-10-23).
- **Why only once its postings were taken.** A list cut short by `MAX_DETAIL_FETCHES` and put on record would hide the postings the budget left for three days, so it stays off the record and the next fetch reads it again.
- **Why `/api/urls` lists it.** The Google sweep pages a query on while it brings links the store does not hold, and a list page it keeps returning would count as new every time.
- **Why after the batch, not inside the callback.** A nested parallel fetch from inside `forEachPageParallel` would open tabs past `workers`; the drain runs when the batch returns, against the same detail budget.

## A temporary outage is not a posting

`detectOutage` ([outage.ts](./outage.ts)) runs after the wall verdict on both detail paths, because a wall answers 503 too and is stored as one: a 502, 503 or 504 (or Cloudflare's 520-524) on the landed document, or a navigation that `Page.navigate` reports failed on the network. The browser path reads the status off `readPageSignals`, the HTTP path off the response. A tab dropped before its page arrived waits too, under its own reason: `no answer` when the request went out and nothing came back, `tab died` when the connection to the tab broke. The scraper submits none of them, so nothing goes on record; the API releases the link's claim when the run reports finished, and the next fetch reads the posting.

- Measured 2026-10-02: the store held 18 outages as postings, all dropped and never read again: 14 Greenhouse 502/503 pages (2026-09-21, 09-30), 2 `ERR_NETWORK_CHANGED` pages (09-29), and 2 Greenhouse navigations with no answer during the 09-30 outage, stored as empty pages.
- `ERR_BLOCKED_BY_CLIENT` is left out: Brave's Shields blocked 4 pages that way (tracker redirects), and they fail the same way on every fetch.
- The navigation's error, not its page text: measured 2026-10-02, Chromium's page for a DNS failure names `DNS_PROBE_POSSIBLE` and no `ERR_` code, while `Page.navigate` returns `net::ERR_NAME_NOT_RESOLVED`. An empty 502 or 503 fails the navigation too, but its error page still reports the status.
- A posting that never recovers is fetched again by every run that lists it, up to the fetch cap, and site health never shows it, since site health counts stored postings only. A refused or unresolved connection fails fast; a server that never answers costs the 35 s navigation bound on every run.
- Re-check: `pnpm exec vitest run --config vitest.e2e.config.ts tests/e2e/outage.test.ts`.

## A run may not take the user's focus

One exception: `BOT_BYPASS_MODE=manual` ([anti-bot/challenge.ts](./anti-bot/challenge.ts)) fronts the challenged tab, raises the window and sends a desktop notification, because a human has 60s to solve the captcha. `BOT_BYPASS_MODE=auto` is the same exception by a shorter route: SeleniumBase activates the tab before clicking a reCAPTCHA or hCaptcha widget, and a click that does not clear the page falls back to the manual wait. It is the default anyway (modes `off | auto | manual`, default `auto`), because a solved captcha saves the run a 60s wait for a human.

Raising the window is two paths, because Wayland forbids a client raising its own: `Page.bringToFront` only selects the tab, so under Hyprland `hyprctl` is told instead, targeting the browser pid resolved from the debug port. `wmctrl` is the X11 path and cannot serve the Wayland one.

`Page.bringToFront` and `Target.activateTarget` are not tab-local: both call through to `Browser::ActivateContents`, which activates the window, and a compositor honouring activation requests (Hyprland's `focus_on_activate`) takes the keyboard with it. So:

- **`revealChallengeTab` no-ops unless the mode is manual.** Its callers in [list-page.ts](./list-page.ts) and [detail-pool.ts](./detail-pool.ts) reach it for a tab the `finally` closes moments later, and an automatic solve is no reason to interrupt anyone; the manual fallback is. Under `BOT_BYPASS_MODE=auto` it stays the only front on that path because the sidecar suppresses SeleniumBase's `bring_to_front()` (above).
- **`BOT_FOCUS_TAB=false` fronts nothing at all.** The wait still runs and a challenge can still lift by itself. It is for runs nobody watches; the e2e suite sets it.
- **Fronting is tied to real input, not to the handler's hooks.** CDP `Input.dispatchMouseEvent` only reaches the selected tab's widget, so a run with `HUMAN_INPUT` on selects its work tab; with it off, `applyFilters` and an interactive `extract` drive synthetic DOM events and nothing is fronted. So no handler sets `humanInput: true`: on Google and LinkedIn it fronted the window every run, twice for LinkedIn and once per Google board.
- **A background tab that falls back to `CDP.New` is a foreground tab.** `Target.createTarget` throws a transient `500` on the browser-level connect under load — 3 times in one run, 2 in the next — and the HTTP `/json/new` fallback opens in front, raising the window on whatever site drew it (euremotejobs, 2026-09-20). The connect is retried 3 times for that reason.
- **On macOS a window Chromium opens itself comes up active and takes the focus from the app in use**, while one opened over CDP with `background: true` does not (probe, 2026-10-06: Safari stayed in front; a foreground CDP window took the focus). The search browser relaunches at every profile rotation, so on macOS it starts with no window and the sidecar opens one in the background (`getStartupArg` in [window-placement.ts](./window-placement.ts)). In a run on the VM with Safari in front, 5 mid-run relaunches left it in front. The main browser still takes the focus once, at a run's start, which Alex accepts (2026-10-06), and `pnpm start-browser` wants its window in front for a login.
- **A newly launched browser window is placed and focused by the compositor**, which no CDP call or Chromium flag can override. The search browser relaunches once per profile rotation (`SEARCH_PROFILE_COUNT` > 1, plus mid-run rotations), so on a tiling compositor it landed on the focused monitor 5-6 times a run. It therefore launches as `--class=postingwatch-search` (`SEARCH_WINDOW_CLASS` in [window-placement.ts](./window-placement.ts)), and a rule pins that one window without touching the user's own Brave. On the development machine (Hyprland 0.56, Lua config):

  ```lua
  o.window("^(postingwatch-search|postingwatch-e2e)$", { no_initial_focus = true })
  hl.on("window.open_early", function(w)
    if w.class ~= "postingwatch-search" and w.class ~= "postingwatch-e2e" then return end
    local ws = hl.get_active_workspace("HDMI-A-1")
    if ws then hl.dispatch(hl.dsp.window.move({ workspace = tostring(ws.id), follow = false, window = "address:" .. w.address })) end
  end)
  ```

  The main browser launches as `--class=postingwatch-browser` (`BROWSER_WINDOW_CLASS`) so a session-restore tool can leave both PostingWatch browsers out by class; here that is `exclude` in `~/.config/omarchy/last-session.ini`. `WINDOW_CLASS` gives every browser one class in place of both: the e2e suite sets `postingwatch-e2e`, which the same hook places, and which that `exclude` lists too. The obvious spellings were measured, and fail:

  - **`monitor = "<name>"` places the window but still moves focus** to that monitor, `no_initial_focus` or not (rechecked on 0.56.2, 2026-10-11); with `no_focus` added, focus landed on whatever else lived there.
  - **`workspace = "3 silent"` pins a workspace number, not a monitor.** A numbered workspace lives on whichever monitor first created it, so once workspace 3 was made on DP-9 every search window opened there, on the workspace in use (2026-10-11). The hook reads the monitor's visible workspace at each launch instead.
  - **`no_initial_focus` holds only off the focused workspace.** A tiled window that lands on the workspace in use still takes the focus; a floating one does not (2026-10-11).
  - **Native Wayland, not XWayland.** `--class` is the app_id there too, so the rule still matches, while an XWayland window asked for activation seconds after mapping and took the foreground despite the rule. Blocking that with `focus_on_activate = false` also blocks the Google `/sorry` wall from raising its window, which manual mode wants.
  - **`SEARCH_MONITOR` and its `--window-position` seeding do nothing here.** Hyprland ignores both, as it does Chromium's own saved bounds, so `resolveSearchWindowPlan` returns `{ useX11: false, seed: null }` under it.

- **On Windows and macOS each browser opens where the user last left it, else side by side on the screen that shows PostingWatch's terminal**, the main browser on the left, because neither has a compositor rule to place it. Without this every launch landed on the primary monitor, at the `--window-position=20,54` SeleniumBase always passes. The terminal's screen decides only where a browser with no usable record opens, so a moved terminal no longer pulls a recorded browser after it.
- **The record is PostingWatch's own: `data/window-main.json` and `data/window-search.json`, which the sidecar writes from `Browser.getWindowForTarget` every 2 s.** Brave's saved bounds cannot serve, because SeleniumBase rewrites `Default/Preferences` and passes its own `--window-size` and `--window-position` at every launch, and Brave often saves none: on the macOS VM (2026-10-06) the three search profiles launched after a reboot held no `browser.window_placement` after clean exits, while the four whose window had changed size on opening (launched at 1280x800, saved at 1280x775) held one. A move raises no CDP event and a signal stops the sidecar together with its browsers, hence the polling. One file per browser, not per profile, so a rotation's next search profile opens where the user left the last one. A record whose center is on no screen, as after unplugging a monitor, is ignored. Checked 2026-10-06 on both VMs: windows moved over CDP were recorded within 4 s and reopened there after a stopped run, on the other monitor and on another search profile too, with no drift between the bounds launched and recorded; with the Mac's second screen removed, the main browser fell back to the terminal's screen.
- **On Windows the terminal's monitor comes from [console-monitor.ps1](./console-monitor.ps1)**, asked about the parent's console: the API starts the fetcher with a console no window shows, and under Windows Terminal the console window is a hidden pseudo window owned by the terminal's. It also lists every monitor, to catch a record on one since unplugged. Checked 2026-10-06 on the Windows 11 VM with two monitors, under Windows Terminal and the classic console, for API runs and `pnpm fetcher`. `SEARCH_MONITOR` and `SEARCH_WINDOW_POSITION` are X11 settings and are not read there.
- **On macOS the terminal's screen comes from [window-list.jxa](./window-list.jxa)**, since SeleniumBase's 20,54 is on the main screen there too. It lists the screens and the windows; when Terminal.app is an ancestor it also names the window whose busy tab has PostingWatch's tty, because a process Terminal is responsible for may script Terminal with no prompt. Asking any other app costs an Automation prompt: from an ssh session the same question hung 2 minutes and left Terminal's control recorded as denied for sshd (2026-10-06). Other terminals therefore get the front window of the nearest ancestor that owns one, and tmux, whose server launchd owns, gets no placement. Checked 2026-10-06 on the macOS 15 VM with a second, virtual screen, before the record existed: API runs on each screen, a mid-run relaunch following the window, and another Terminal window in front on the other screen, where the front-window rule would have put Brave.
- **On Windows the placement flags do not decide whether a new window takes the foreground; the process that launches it does.** Measured 2026-10-06: 23 probe launches of Brave through the sidecar, with and without the flags and the console lookup, all opened behind the window in use. API runs started after PostingWatch's terminal had lost focus never took it either (7 launches). A `pnpm fetcher` typed in a terminal did take it, 13 s after a click into another window, with the old placement too. Windows Terminal can also leave its console's processes that permission until the terminal gains and loses focus once.

## An injected function may not name an inner function

`pageExtractor` and each handler's `extractLinks` run in the page as their own source (`fn.toString()`). tsx compiles with esbuild's `keepNames`, which wraps every named inner function in `__name()`, a helper the page does not define: the evaluate throws and the page reads as empty. Measured 2026-09-25 with tsx 4.21. Inline arrows passed to `map` or `forEach` get no name and are fine, which is why the page text is built by a loop over a stack. Vitest's transform does not add `__name`, so `tests/page-extractor.test.ts` asks tsx for the source itself.

## An isolated world belongs to one document

Every read through `evaluateIsolated` (page text, meta, HTML, the bot verdict) runs in a world the page cannot see, and a detail tab reads several postings in turn. Execution context ids are counted per renderer process and a cross-site navigation starts a new one, so the world id kept from the last posting named whichever context of the next page had that number. When the next page had more frames, that was an iframe, and its empty body was stored as the posting. `getIsolatedContextId` ([tab.ts](./tab.ts)) keeps the world with the main frame's `loaderId` and makes a new one per document.

- Measured 2026-10-02 on the 36 postings stored with no text from 2026-09-29 to 10-01, mostly Google's results: refetched with a world per document, 35 came back with their text. The 36th, Merck's, also needed `pageExtractor` to skip links inside `<svg>`.
- Re-check: `pnpm exec vitest run --config vitest.e2e.config.ts tests/e2e/pitfalls.test.ts -t "reads every posting|inline SVG"`.
- A script that throws is logged once (`isolated evaluate threw`) and returns null; it is not run again, since the world it threw in is the document's own. Before 2026-10-02 neither bug left a line in the fetch log.
- A redirect between the frame-tree read and the call can still hand over a stale id, so every read refuses to run outside the top frame and retries in a fresh world.

## Live browser inspection

> **Do not use the `chrome-devtools-mcp` tools here.** The plugin ignores its `--browserUrl` flag and launches its own blank Chrome with no session, not the browser the scraper drives. Use the CDP recipe below.

`pnpm start-browser [url…]` launches through the SeleniumBase sidecar on the profile at `CHROME_USER_DATA_DIR`, opens each URL in a tab, and **prints the port it bound**. It stays in the foreground until the browser is closed (`waitForBrowserClose` polls CDP, since nothing announces a closed window) or Ctrl-C, because the browser is a child of the sidecar and the sidecar a child of that command; the dashboard's Walled listings button runs it the same way through the API. Persistent cookies survive a restart and session cookies do not (above). A fetch attaches to the browser on `CHROME_CDP_URL` or the one recorded in `<profile>/.postingwatch-cdp` instead of launching a second; nothing else is adopted, because a browser SeleniumBase did not launch does not carry its stealth.

**Never assume 9223**: SeleniumBase picks a free port. Read it off the running browser (`--type=` drops the renderer subprocesses, which echo the flag):

```bash
pgrep -af remote-debugging-port | grep -v -- '--type=' \
  | grep -o 'remote-debugging-port=[0-9]*' | cut -d= -f2 | sort -u
PORT=<the port from above>
curl -s http://localhost:$PORT/json/version   # Brave reports a Chrome build; refused → pnpm start-browser
curl -s http://localhost:$PORT/json | python3 -c "import sys,json; [print(t['type'], t['url'][:80]) for t in json.load(sys.stdin)]"
```

To run JS in the live browser, save this as `/tmp/inspect.mjs` and run it from the repo root as `PORT=<port> node --input-type=module -e "$(cat /tmp/inspect.mjs)"`, so `chrome-remote-interface` resolves from the root's `node_modules`:

```js
import CDP from 'chrome-remote-interface';

const host = '127.0.0.1';
const port = Number(process.env.PORT);
// An existing tab has its session loaded; a new tab on a freshly started
// browser hits LinkedIn's bot check.
const pages = await (await fetch(`http://${host}:${port}/json`)).json();
const tab = pages.find((t) => t.type === 'page' && t.url.startsWith('https://'));
if (!tab) throw new Error('No logged-in tab: open the site in that browser first');
const c = await CDP({ host, port, target: tab.id });
await c.Page.enable();
await c.Page.navigate({ url: 'https://...' });
await c.Page.loadEventFired();
await new Promise((r) => setTimeout(r, 3000)); // SPA render
const { result } = await c.Runtime.evaluate({ expression: 'document.title', returnByValue: true });
console.log(result.value);
await c.close();
```

`Network.requestWillBeSent` is the fast way to find the AJAX endpoint behind a search that does not change the URL. Keep one-off scripts in `/tmp/` and delete them after; check bot-detection failures against [bot-detector.rebrowser.net](https://bot-detector.rebrowser.net/).
