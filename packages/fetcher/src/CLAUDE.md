# Fetcher

Everything that touches a browser or a board. One run, `runOnce` in [run.ts](./run.ts), checks the API, walks every site in parallel (`runAllSites` in [scraper.ts](./scraper.ts)), and for each site reads the board's list pages, hands the links to the API (`filterLinks` claims the unseen ones), reads each claimed posting's detail page, and submits the facts (`submitJob`). At the end it records site health, takes a second look at notified LinkedIn postings, and reports the login and bot walls it met. Launch, stealth and profile choice belong to SeleniumBase in a Python sidecar; tabs, extraction, waits and human input run here over `chrome-remote-interface`, which speaks the same protocol to the same browser. Per-board parsing is in [handlers/CLAUDE.md](./handlers/CLAUDE.md), the ATS reader in [ats/CLAUDE.md](./ats/CLAUDE.md).

| Concern | Where |
| --- | --- |
| one run, start to finish | [run.ts](./run.ts) |
| the site loop, the detail loop, `factsFromPage`, a list reached as a detail page | [scraper.ts](./scraper.ts) |
| a board's list source (`page`, `interactive`, `feed`) and its batches | [list-source.ts](./list-source.ts), [list-page.ts](./list-page.ts) |
| detail pages in parallel tabs, the three phase budgets | [detail-pool.ts](./detail-pool.ts), [page-wait.ts](./page-wait.ts), [pool.ts](./pool.ts) |
| the Python launcher and its Node client | [sidecar.py](../../browser-sidecar/sidecar.py), [sidecar.ts](./sidecar.ts), [uv.ts](./uv.ts) |
| which browser runs | [browser-binary.ts](./browser-binary.ts) |
| each browser's endpoint, its launch flags, the `.postingwatch-cdp` record | [cdp-endpoint.ts](./cdp-endpoint.ts) |
| where a window opens, per OS | [window-placement.ts](./window-placement.ts), [console-monitor.ps1](./console-monitor.ps1), [window-list.jxa](./window-list.jxa), [terminal-monitor.ts](./terminal-monitor.ts) |
| the Podman container the browsers run in | [browser-container.ts](./browser-container.ts), [browser-container-deps.ts](./browser-container-deps.ts), [../../browser-container/](../../browser-container/) |
| one tab: open, isolated world, reset | [tab.ts](./tab.ts) |
| the navigator shim and the foreground emulation | [stealth.ts](./stealth.ts) |
| the wall-then-outage verdict every detail path shares | [page-verdict.ts](./page-verdict.ts), [anti-bot/bot-bypass.ts](./anti-bot/bot-bypass.ts), [outage.ts](./outage.ts) |
| the captcha solver, the manual wait, the window raise, the sound | [anti-bot/challenge.ts](./anti-bot/challenge.ts), [anti-bot/sound.ts](./anti-bot/sound.ts), [../audio-extension/](../audio-extension/) |
| mouse, keyboard and scroll that look human | [anti-bot/human-input.ts](./anti-bot/human-input.ts) |
| the search browser two sites share | [search-browser-gate.ts](./search-browser-gate.ts) |
| the LinkedIn second look | [recheck.ts](./recheck.ts) |
| HTTP to the API | [client.ts](./client.ts) |
| site health | [site-health.ts](./site-health.ts), [handler-health.ts](./handler-health.ts) |
| finding public Telegram channels that post jobs for this search, run by the API for the dashboard | [telegram-discovery.ts](./telegram-discovery.ts) |

[browser.ts](./browser.ts) only re-exports the browser files for the scripts and the e2e suite.

## Changing things

Settings keys are their `settings.jsonc` name, which is also the environment variable. Unit tests run with `pnpm vitest run <path>`; the e2e suite (`pnpm test:e2e`) launches real browsers.

| To | Edit | Then run |
| --- | --- | --- |
| run another Chromium browser | `BROWSER_PATH` (an absolute path to the executable); the Brave lookup is `findBrowserBinary` in [browser-binary.ts](./browser-binary.ts) | `pnpm vitest run packages/fetcher/tests/browser-binary.test.ts` |
| add or drop a launch flag | `launchVisibleBrowser` in [cdp-endpoint.ts](./cdp-endpoint.ts) adds flags; SeleniumBase's own defaults are edited in the `Config` subclass in [sidecar.py](../../browser-sidecar/sidecar.py); container GPU flags are `getContainerBrowserArgs` in [browser-container.ts](./browser-container.ts) | `pnpm vitest run packages/fetcher/tests/cdp-endpoint.test.ts`, `pnpm test:sidecar` |
| change how many sites a run walks at once | `SCRAPE_WORKERS` (default 3) | `pnpm vitest run packages/fetcher/tests/scraper.test.ts` |
| change how many detail tabs a site opens | `FETCH_WORKERS` (default 3); a board caps its own with `maxFetchWorkers` in [handlers/types.ts](./handlers/types.ts) | same |
| change a CDP timeout | `EVALUATE_TIMEOUT_MS` in [tab.ts](./tab.ts); `PAGE_LOAD_TIMEOUT_MS` and the three phase sums in [page-wait.ts](./page-wait.ts); `LAUNCH_TIMEOUT_MS` and `SOLVE_TIMEOUT_MS` in [sidecar.ts](./sidecar.ts), which must stay above `SOLVE_TIMEOUT_SECONDS` in [sidecar.py](../../browser-sidecar/sidecar.py) | `pnpm vitest run packages/fetcher/tests`, `pnpm test:sidecar` |
| change the captcha behaviour | `BOT_BYPASS_MODE` (`off`, `auto`, `manual`), `BOT_MANUAL_TIMEOUT_MS`, `BOT_SETTLE_TIMEOUT_MS`, `BOT_FOCUS_TAB`; `AUTO_CLEAR_TIMEOUT_MS` in [anti-bot/challenge.ts](./anti-bot/challenge.ts) | `pnpm vitest run packages/fetcher/tests/challenge.test.ts` |
| add a bot-wall pattern | `WALL_MARKERS` (one hit decides, with its kind) or `WALL_PHRASES` (needs a refusal status or an interstitial path too) in [anti-bot/bot-bypass.ts](./anti-bot/bot-bypass.ts); check the phrase against stored postings first (below) | `pnpm vitest run packages/fetcher/tests/bot-bypass.test.ts` |
| treat another status or network error as an outage | `OUTAGE_STATUSES`, `TRANSIENT_NET_ERRORS` in [outage.ts](./outage.ts) | `pnpm vitest run packages/fetcher/tests/outage.test.ts` |
| change where a window opens | Windows and macOS: `getDefaultPlacement` in [window-placement.ts](./window-placement.ts); Linux under X11: `SEARCH_MONITOR`, `SEARCH_WINDOW_POSITION`, `SEARCH_WINDOW_SIZE`; Hyprland: a window rule on the class `postingwatch-search` (below) | `pnpm vitest run packages/fetcher/tests/browser.test.ts` |
| give the browsers one window class | `WINDOW_CLASS` (replaces both `postingwatch-browser` and `postingwatch-search`) | same |
| run the browsers in a container | `BROWSER_CONTAINER` (`off`, `nvidia`, `amd`, `intel`, `software`); needs Podman, and Linux for a GPU | `pnpm vitest run packages/fetcher/tests/browser-container.test.ts` |
| spread Google queries over several search profiles | `SEARCH_PROFILE_COUNT`, `SEARCH_USER_DATA_DIR` | `pnpm vitest run packages/fetcher/tests/search-browser-gate.test.ts` |
| change the LinkedIn second look | `RECHECK_LIMIT`, `PACE_MS`, `WALL_PAUSE_MS`, `MAX_WALLS_IN_ROW` in [recheck.ts](./recheck.ts) | `pnpm vitest run packages/fetcher/tests/recheck.test.ts` |
| load an extension into the browsers | put it under `data/extensions/<id>/` with `pnpm install-extensions` | |
| attach a fetch to a browser already running | `CHROME_CDP_URL`; the profile is `CHROME_USER_DATA_DIR` | |
| inspect a running browser over CDP | the recipe at the end | |
| run the sidecar's own tests | | `pnpm test:sidecar` (needs uv and Brave) |

## Launch

The sidecar launches each browser through SeleniumBase CDP Mode and reports the remote-debugging endpoint to `sidecar.ts`. The call is read out of SeleniumBase's source, not its docs, and four parts of it hold:

- `headed=True` is mandatory. On Linux the alternative is an Xvfb virtual display, which would hide the window a `BOT_BYPASS_MODE=manual` challenge is solved in.
- The port is SeleniumBase's to choose. A port passed alone is discarded for a free one, and a host and port together mean "attach to that", so `resolveCdpEndpoint` reports back whatever it bound. Never assume a port.
- The binary is named on every launch, and `findBrowserBinary` returns an absolute path. SeleniumBase's own default is Chrome, and the fingerprint defence here is Brave's; it stats the path rather than searching `PATH`. Only Brave is looked for, on every OS. `BROWSER_PATH` replaces the lookup, and a path naming no file stops the launch rather than handing the run to another browser and profile. An attach to `CHROME_CDP_URL` runs no binary, so it works on a machine with no browser found.
- A supplied profile is never deleted, but `<profile>/Default/Preferences` is replaced with SeleniumBase's defaults on every launch. Copy a profile you cannot afford to lose, and never write a pref there for the launch to read.

What the browser launches with:

- SeleniumBase's defaults carry `--disable-background-timer-throttling`, `--disable-renderer-backgrounding` and `--disable-backgrounding-occluded-windows`. Without them an occluded window's timers run about once a minute and parallel detail tabs never hydrate; check they survive a SeleniumBase upgrade.
- The sidecar drops two flags SeleniumBase passes on every Linux, so Brave's sandbox stays on. `--no-sandbox` came with 4.60.4 (2026-12-19), unnoticed because the dependency has a minimum version and no upper one: without the sandbox one bug in Brave gives a page the user's files, or in the container every signed-in profile. `--disable-setuid-sandbox` leaves user namespaces as the only sandbox, which Ubuntu 23.10+ denies through AppArmor, and every launch aborted with "No usable sandbox!". Brave refuses to start as root with its sandbox on.
- `launchVisibleBrowser` adds only what the defaults miss, never `--user-data-dir` or `--remote-debugging-port`, which the sidecar sets. Its window flags and `--use-gl=angle` come last, because the last value of a switch wins: Brave's wrapper puts `~/.config/brave-flags.conf` ahead of ours, and a distro flag of `--use-gl=desktop` leaves a Wayland browser no WebGL (whoishiring.io's map threw and the site rendered nothing).
- Every launch deletes `Default/Sessions` first, in the sidecar: on macOS and Windows the container's profiles are in a Podman volume no other process sees. Brave otherwise reopens the last session's tabs, and a restored results page sends its Google query again. No pref can stop the restore, because the launch replaces the Preferences file. Persistent cookies, history and cache stay, so a profile keeps its age; session cookies do not, so a login held in one ends with the browser.
- A stop ends the browser's whole process tree (`_stop_browser`). SeleniumBase ends only the pid it started, and for Brave's .deb that is `/usr/bin/brave-browser`, a script that does not exec, so Brave stayed running and the next rotation adopted it, last session and all.
- SeleniumBase waits about 4 s for a new browser, then connects to it as to one somebody else started and forgets its pid. The sidecar finds the pid again by the profile in the command line, and ends a browser whose launch failed. Without it a Brave that took 6 s to start failed the next launch on its profile and left 11 processes after a close (2026-12-29).
- The audio extension is always loaded; `data/extensions/<id>/` adds the user's. Branded Chrome 137+ ignores `--load-extension`, and an attach passes no flags.

Per OS, each checked by `pnpm test:sidecar`:

- Windows: stdin is read on a thread, because the Windows event loop cannot read a pipe on stdin (cpython #71019). The owner is watched through psutil, because `os.kill(pid, 0)` sends a console Ctrl+C event there and reports a dead pid as alive. Brave learns whether the account's password is blank by signing in with an empty one, once per user-data dir, and Windows logs that as a failed sign-in; Windows 11 locks the account after ten in ten minutes, which fresh e2e profiles reached. The sidecar writes the answer into the profile's `Local State` before each launch (`_answer_blank_password_check`), only when Brave has cached none.
- macOS: Brave starts through [disclaim.py](../../browser-sidecar/disclaim.py), so it answers for itself in the privacy checks instead of being charged to Terminal, which otherwise gets "Terminal was prevented from modifying apps on your Mac" and loses App Management. The private call is `responsibility_spawnattrs_setdisclaim`; without it the launch falls back to a plain exec. A browser started with `--no-startup-window` gets its first window from the sidecar, opened over CDP with `background: true`, because `cdp_util.start` fails on a browser with no tab. uv runs under `DEVELOPER_DIR=/var/empty/no-developer-tools` on a Mac without the Command Line Tools (`getUvEnv`), because uv runs `install_name_tool` on every CPython it installs and that stub opens the "Install Command Line Developer Tools" dialog; a developer folder that does not exist makes the stub exit 1 with no dialog, while an unset or empty value opens it (checked 2026-10-15).

## The sidecar's lifetime

- The sidecar dies with the run and takes its browsers with it: `shutdownSidecar` on the way out of a fetch, stdin EOF otherwise, and failing both, a watchdog on the owner's pid. `uv run` can outlive the run holding the pipe open, which left a browser running for minutes. `pnpm start-browser` and `pnpm open-sites` stay in the foreground for the same reason.
- It is a process tree of its own (`TREE_SPAWN_OPTIONS`), so the kill reaches Python and the browsers rather than only the `uv` wrapper. On POSIX that puts it out of reach of a Ctrl+C on the run's group, so the fetcher forwards SIGINT, SIGTERM and SIGHUP (`forwardExitSignals`) and then dies of the signal.
- It reads one command at a time, so a launch blocked inside `cdp_util.start()` holds up every later command, the search browser's launch included.
- A solve is bounded in the sidecar at 45 s (`SOLVE_TIMEOUT_SECONDS`), under the Node side's 60 s, so the reply still arrives. A solve on a tab another extraction had closed never answered, and the search browser's relaunch queued behind it until the Google sweep stopped.
- Profile rotation lives in `list-page.ts` over the endpoint caches, not in SeleniumBase: Chrome allows one instance per profile dir, so `rotateSearchProfile` closes the live browser and the next resolve launches on the dir it picked.

## A running browser must be findable

SeleniumBase picks the port, so a live browser's address exists only in the memory of the process that launched it. Lose it and Chrome refuses a second instance on the profile dir, so the relaunch fails however often it is retried: one `WebSocket is not open` on a detail page once dropped the cached endpoint, and the run spent the rest of its life asking for launches that could not succeed, as did every later run. So `launchVisibleBrowser` writes `<profile>/.postingwatch-cdp` after a launch, and both resolvers probe it before launching. The record holds the browser's own id beside its port, because on macOS and Windows ten published ports serve every browser and the search browser could be answering on the port the main one had. A stale record costs one refused probe and then an ordinary launch. Only PostingWatch writes that file, and nothing else is adopted: a browser SeleniumBase did not launch does not carry its stealth. `closeAllTabs` resolves the endpoint too, from the `finally` of `runAllSites`, so a cleared cache would take the run down after the postings are fetched.

## The container

`BROWSER_CONTAINER=nvidia|amd|intel|software` runs the sidecar and its Brave inside the `postingwatch-browser` container, shown in a browser tab through neko on port 1357. Measured 2026-10-21 on an RTX 4050 and a Radeon 680M; Intel has only its lookup and its error checked on real hardware, and the install VMs run its mode on a virtio GPU.

- Podman, not Docker, since 2026-12-29, because it is the shorter install: one package, no root service, no group that amounts to root and no new login before it works. Docker also denied Fedora's home mounts, and `docker build` needs `docker-buildx`, which Ubuntu's `docker.io` only suggests. Checked rootless on Ubuntu 26.04, Mint 22.3, Fedora 44 and Arch VMs.
- A first start picks the mode once and stores it (`detectContainerMode`): on Linux AMD, then Intel, then NVIDIA, on macOS and Windows `software`, whichever passes every check, else `off`. A Linux with none of those GPUs, such as a virtual machine, fetches on the desktop. Stored rather than worked out on each run, because the two browsers hold separate logins: a run that fell back to the desktop while Podman was broken would meet every board logged out.
- `--userns keep-id:uid=1000,gid=1000` makes the container's `neko` you outside, whatever your uid, so the profiles stay yours and the render node opens on the access your desktop session has. It takes a uid from Podman 4.3 on; Ubuntu 22.04 and Mint 21 ship 3.4 and fetch on the desktop. `--user root` is supervisord's, which drops to `neko` itself.
- Podman's native overlay cannot shift ids without root, so the first container under that mapping copies the whole image: 88 s and 4 GB on the Ubuntu VM, then under a second for each later one (2026-12-29). `buildBrowserImage` runs one right after the build, so the wait is not the first launch's.
- `label=disable`: Fedora's SELinux denies a container the home folders it mounts.
- The sidecar runs inside the container through `podman exec -i`, not attached to a Brave started there, so launch, rotation and the solver share the desktop's code path. `--network host` makes the endpoints it reports on 127.0.0.1 reach the host.
- No owner pid is passed: the container cannot see host pids, so psutil read the owner as gone and the sidecar exited at once. stdin EOF stops it, and a killed `podman exec` client gives that too.
- `seccomp=unconfined`: Podman's default profile denies the namespaces Brave's own sandbox needs, and unconfined keeps that sandbox on, which beats `--no-sandbox`. nvidia mode passes `--disable-gpu-sandbox`, which leaves pages sandboxed and frees the graphics process alone: with its sandbox on, that process crashed at the first WebGL context, and after three crashes pages had none (RTX 4050, Brave 159, 2026-12-29). On amd and in `software` Chromium leaves that process unsandboxed by itself.
- Profiles live under `data/container-profiles`, each keeping its basename, not the host ones: the host's Brave encrypts cookies with a keyring key the container cannot read, and the container's Brave may upgrade a profile the host still opens. The browsers start logged out.
- No host window placement applies: the container has one 1440x900 screen and openbox maximizes every `postingwatch-*` window. 1440x900 is a mode the Dockerfile adds to neko's `xorg.conf`. It replaced 1920x1080 on 2026-11-04. With the GPU flags on, Brave's own CPU barely moved (−2% over 63 pages, inside the spread), so the gain is fewer pixels for neko to grab and encode.
- The GPU is reached through ANGLE on GL (`--use-angle=gl-egl --ignore-gpu-blocklist`, then `--use-gl=angle`), with Brave run under the image's VirtualGL (`vglrun -d egl`), since neko's dummy X server has no DRI3 and plain GL lands on llvmpipe. ANGLE on Vulkan, used until 2026-10-28, named the GPU but gave a WebGL parameter and extension set no desktop Chrome ships, and no hardware video decode. AMD and Intel mount their render node at `/dev/dri/renderD128` and pass `--render-node-override` for it, which VA-API decode needs; Intel also lacks `intel-media-va-driver` in the image. The X mode is 60 Hz because `requestAnimationFrame` follows it on the GL backend.
- The font set is the image's own list after purging neko's Indic, CJK and X bitmap faces (580 to 453 in `fc-list`). CreepJS still reads one emoji rendering against a desktop's five; the default sans-serif (Noto Sans here, Liberation Sans on the host) is the untested lead.
- The container runs on the host's time zone (`TZ`), because it shares the host's egress IP. The image's UTC beside a Georgian IP is the clock-versus-IP mismatch DataDome and Fingerprint document scoring (2026-10-26).
- neko's touchscreen is cut from the image's `xorg.conf`: as the core pointer it made pages read `maxTouchPoints` 10, pointer coarse and no hover, a touch-only Linux desktop. `NEKO_DESKTOP_INPUT_ENABLED=false` goes with it or neko crash-loops on the driver's socket, and touch from a phone viewing the tab stops working.
- neko runs full ICE: under `NEKO_WEBRTC_ICELITE` the stream stayed at "checking" and never connected.
- The view is encoded at 10 fps, enough to watch a run and solve a captcha: H.264 on the GPU for amd (VA-API, conversion and encode on the render node) and nvidia (NVENC), and software VP8 for intel, whose VA driver the image lacks (`CAPTURE` in [browser-container.ts](./browser-container.ts)). neko builds the pipeline only while someone watches, including a tab left open in the background. With a viewer attached under load (2026-11-04), neko, Xorg and the viewer took 0.26 cores on amd, 0.24 on nvidia and 0.47 on the intel path, against 1.26 for neko's default VP8 at 1080p and 25 fps. Measured as neko's, Xorg's and a headless viewer's CPU during a 63-page detail-pool replay at the maximized window; re-check after an encoder or pipeline change the same way.
- Brave's usage reports are off by machine policy ([brave-policies.json](../../browser-container/brave-policies.json) in `/etc/brave/policies/managed`): P3A, the daily usage ping and crash reports. So is the bar that names an unsupported flag, which nvidia mode's `--disable-gpu-sandbox` brings up and which took 56 px from the page. That is the container only; the host would need a root-owned file. No other Brave policy is set, because many change what a page sees (Shields, de-AMP, debounce, language, GPC), and turning off Rewards, News, Wallet, Speedreader and the hang watcher measured no CPU or memory gain (2026-11-04).
- `/home/neko/.cache` must belong to `neko`: owned by root, it left Mesa without a shader cache, and each Brave launch cost 3.1 CPU-seconds instead of 2.5.
- The mounts have paths of their own under `/postingwatch`, and `toContainerPath` translates what goes into a launch, because a `C:\` path is none in there.
- On macOS and Windows Podman runs containers in a virtual machine (`hasPodmanMachine`), which changes five things. Checked on Windows 11 with Podman 6.2.1 and WSL 3.0.5 on 2026-12-29; no Mac was at hand.
  - Only published ports reach the computer, and WSL forwards no UDP. neko's video goes over one TCP port (`NEKO_WEBRTC_TCPMUX`), and the sidecar relays each browser's debugging port, which Brave binds on loopback at a number of its own, through 1360-1369 (`POSTINGWATCH_RELAY_PORTS`).
  - The profiles are in the volume `postingwatch-profiles`: SQLite and LevelDB want locks a shared folder does not keep.
  - `--hostname` is fixed, because Brave refuses a profile whose lock names another host, and each container gets a new name.
  - There is no GPU, so `software` passes SwiftShader's flags. With none of them Chromium gives a page no WebGL at all; llvmpipe also works, but its first page took 8 s against 2 s.
  - On Apple silicon the image is arm64, on neko's plain base (`--build-arg BASE=base`): the NVIDIA base and its VirtualGL exist for amd64 alone. Brave's arm64 build names itself `Linux x86_64` to a page, as every Linux Chromium does.
  - The machine is off after each restart of the computer. `startPodmanMachine` starts it with the container; only a first `pnpm start` makes one (`createPodmanMachine`), since that downloads up to 1 GB.
- Host networking shares the X server's abstract socket, so a second container needs its own `DISPLAY`; the container cannot open the desktop's `:0`.
- The API checks the machine and builds the image on a settings save that turns the container on or changes its GPU, and at API start when it is on (`browser-container-deps.ts`), so the first fetch does not wait minutes on a silent build. `podman build` streams its lines through `spawn`; `execFile`'s 1 MB buffer cut a cold build off.
- `ensureBrowserContainer` runs the whole start on its first call in a process; after that a call costs one neko `/health` probe and starts the container again only when neko does not answer. The long-lived API's start route needs that, since the user or a fetch run's exit can stop the container under it; concurrent callers share one start.
- The API stops the container when it exits (`podman stop --time 10`, which lets supervisord close Brave so the profile is written), when this API ever had it on or the setting has it on now. The e2e suite's scratch APIs run with it off and stopped the user's container on every exit until 2026-10-28. A killed API leaves it running and the next start reuses it.

## Stealth is subtraction

[stealth.ts](./stealth.ts) drives a real, headful Brave profile, which ships consistent fingerprints (WebGL, devices, plugins, `chrome.*`). Overwriting them with JS stubs manufactures the inconsistencies reCAPTCHA Enterprise and DataDome score on, so none are touched.

- Fingerprint defence belongs to Brave's farbling and Shields, which look like millions of real users.
- `navigator.webdriver` needs no flag: CDP Mode attaches no WebDriver, so a launched Brave reports `webdriver: false` with no own property.
- One artifact is patched: CDP and extension injection leak own properties onto the `navigator` instance, where real Chrome exposes them on `Navigator.prototype`. That is the whole shim.
- The script runs in every frame (`addScriptToEvaluateOnNewDocument`), and patching globals inside a reCAPTCHA or Turnstile frame breaks it.
- `installStealth` also makes every tab report foreground, focused and visible (`Emulation.setFocusEmulationEnabled`, `Page.setWebLifecycleState`). Chrome throttles timers, RAF and paint in background tabs, and an SPA then serves skeleton HTML: about 1300 chars of chrome and no description, which fails the length and language checks. Both calls fail silently on older Chromium.
- `tests/e2e/bot-detection.test.ts` checks it: BotD 2.0 finds no bot, and FingerprintJS reads two Brave profiles as different devices through farbled canvas and audio. BotD's two other failed sources are normal: Brave removes `navigator.connection`, and `window.process` exists only in Electron.

## CDP bounds

A renderer stuck in a loop answers no `Runtime.evaluate`, and a readiness poll (`while (Date.now() < deadline) { await evaluate(...) }`) cannot re-check its deadline while one await hangs. One LinkedIn tab stuck loading once stopped a run dead, and the login walls it had hit never reached Telegram.

- `evaluateIsolated` carries `EVALUATE_TIMEOUT_MS` (10 s) itself, over its world lookup as well as the call; every raw `Runtime.evaluate` helper is wrapped in it, and callers needing a tighter bound wrap their own on top.
- Bounding awaits one at a time does not hold: one posting hit three unbounded awaits in one load (`Page.navigate`, which commits on response headers so a silent server never returns it, then both evaluates in `waitForDomStable`, then `handleBotChallenge`), and each bound moved the hang to the next await. So `forEachPageParallel` bounds the whole attempt in three phases: load, challenge, extract. Each budget is the sum of what it wraps, not a round number.
- Three phases rather than one because one term is a human. `BOT_MANUAL_TIMEOUT_MS` is how long a manual solve may take, and folding it into one budget bought every ordinary posting a wait nobody used: a wedged tab took 165 s to spot instead of the load phase's 65 s. The challenge budget is spent only when a challenge is on the page.
- A timeout in any phase closes the tab, the challenge one included. An unsolved captcha never gets there: `manualResolve` returns false inside its own budget and `detectBotWall` marks the posting walled. Blowing the challenge budget means something stopped answering.
- A tab that blew a long bound is wedged, not slow, and is closed rather than handed the next URL: a renderer that stopped answering never starts again. Only the navigate and attempt bounds mean this; a 5 s extract timeout is a slow page.
- A worker whose tab is dropped opens another and keeps draining the queue, or the last worker's exit would strand every URL left.
- `listTargets` bounds every `/json/list` read (`CDP_LIST_TIMEOUT_MS`), because Node's HTTP client has no default timeout and `closeAllTabs` runs in a `finally`.
- `tests/e2e/stuck-detail.test.ts` checks it: a fixture posting that never answers and one that blocks its renderer mid-stream, and the run still finishes.

## Tabs

- One connection, one protocol fetch: every `CDP()` connect downloaded Brave's 1.6 MB `/json/protocol` and parsed it, 15 ms of Node CPU and 8 ms of the browser's each, about 150 times a run (2026-11-04, measured as 40 connects to a container Brave). `connectCdp` in [tab.ts](./tab.ts) fetches it once per process and passes it to every later connect (4 ms each). It is fetched from the browser rather than taken from the library (`local: true`), so the description is always the build's own. Every connect goes through `connectCdp`.
- A list page always opens its own tab. Adopting an open tab by origin and path let parallel site workers share one: four Indeed searches all use `/jobs`, two read one result page, two were never read, and whichever finished first closed the tab under the other's captcha solve. `tests/e2e/scenarios/indeed.ts` forces that overlap.
- `resetTabsAt` opens a blank tab before closing the rest, so the browser is never momentarily tabless and exiting. The close sits in a `finally` because `withTimeout` does not cancel: an open that ran past its bound still lands its tab, and a reset that then closed nothing added one tab per cycle. `BLANK_TAB_BUDGET_MS` is held above `newBackgroundTab`'s worst case for the same reason. With no blank at all the oldest page stays open. A search-browser page closes only its own tab (`closeTabKeepingBrowser`).
- A connect that names no tab goes to the browser's own address (`connectCdp`). Left to chrome-remote-interface it goes to the first tab listed, and one that is closing answers 500: 39 of 150 connects while tabs opened and closed (2026-12-29), which kept the sound off through a captcha. Opening a tab still tries 3 times before the `CDP.New` fallback, which opens in the foreground and raises the window on whatever site drew it.
- An isolated world belongs to one document. Execution context ids are counted per renderer and a cross-site navigation starts a new one, so a world id kept from the last posting named whichever context of the next page had that number; when the next page had more frames that was an iframe, and its empty body was stored as the posting (35 of 36 empty postings came back with text once fixed, 2026-10-02). `getIsolatedContextId` keys the world on the main frame's `loaderId`. Every read refuses to run outside the top frame and retries in a fresh world, since a redirect between the frame-tree read and the call can still hand over a stale id. A script that throws is logged once (`isolated evaluate threw`) and returns null. Re-check: `pnpm exec vitest run --config vitest.e2e.config.ts tests/e2e/pitfalls.test.ts -t "reads every posting"`.
- An injected function may not name an inner function. `pageExtractor` and each handler's `extractLinks` run in the page as their own source (`fn.toString()`), and tsx compiles with esbuild's `keepNames`, which wraps every named inner function in `__name()`, a helper the page does not define: the evaluate throws and the page reads as empty. Inline arrows passed to `map` or `forEach` get no name and are fine. Vitest's transform does not add `__name`, so `tests/page-extractor.test.ts` asks tsx for the source itself.

## The search browser

Google's sweep and LinkedIn's guest search run on the search browser (`useSearchBrowser`), on a separate profile, because LinkedIn bounced about 1 search in 4 to its homepage on the main browser. With three sites read at a time the two collided in three ways, each pinned by an e2e test (`search-browser.test.ts`, `search-browser-shared*.test.ts`):

- A tab reset per page closed the other site's tab. The reset runs once per launch, in `resolveSearchCdpEndpoint`, and a page closes only its own tab.
- A mid-sweep rotation relaunches the browser and kills every tab. `SearchBrowserGate` makes a rotation wait for the other pages to finish (LinkedIn's read is about 25 s) and holds new pages back until the relaunch is done. Reloading a killed page on the new profile loses an interactive page's progress and sends the site a second search.
- Both sites resolved the endpoint at once and launched two browsers on one profile. The launch is shared.

## Bot walls and outages

`detectBotWall` is the single verdict, and the list path, the detail path and the challenge dispatcher all feed it the same `readPageSignals` probe (text with frame lines, title, landed URL, HTTP status), so a page walled in one place is walled everywhere. `judgePageAnswer` in [page-verdict.ts](./page-verdict.ts) runs the wall verdict first and `detectOutage` after it, because a wall answers 503 too.

- The kind decides what a run does. A `challenge` gets the solver, the manual wait and the retries. A `block` has nothing to solve and drops as `bot-block`; waiting on it fronted the tab for a minute per posting.
- A status never makes a wall alone. It only lets a single phrase count (`corroboration`), as does an interstitial path segment: Greenhouse's outage page answers 503 and is not a wall, and an empty page answering 429 stays an empty page.
- Measured 2026-09-29 on a store of 7,178 pages: the verdict flags 37 walls (33 Cloudflare blocks on one host, Akamai, Wordfence, AmbitionBox, a reCAPTCHA page) and no posting. Live, it read Cloudflare, Akamai, Wordfence, AmbitionBox, PerimeterX and DataDome walls by kind and passed the reCAPTCHA, hCaptcha and Turnstile demo forms.
- Markers for vendors not met yet (Imperva, Sucuri, Vercel, AWS WAF's 405, "pardon our interruption", "blocked by network security") come from Crawl4AI's `antibot_detector.py` tier 1 and the vendors' own docs.
- Check a new phrase against stored postings before adding it, because a posting it flags is dropped unread: bare `security check` matched 8 stored postings, so the AmbitionBox wall got `quick security check`. The check: `sqlite3 -readonly data/postingwatch.db "select id, status, title from jobs where instr(lower(json_extract(facts, '$.text')), '<phrase>')"`.
- Aggregators set `skipTextBlockCheck`, which drops the auth and error phrase heuristics only, since their SERP snippets carry "join to apply". The cross-origin auth check and the bot verdict still run.

An outage is not a posting. `detectOutage` returns a retry reason for a 502, 503, 504 or Cloudflare 520-524 on the landed document, or a navigation `Page.navigate` reports failed on the network (`TRANSIENT_NET_ERRORS`). A tab dropped before its page arrived waits too, as `no answer` or `tab died`. The scraper submits none of them; the API releases the claim when the run reports finished, and the next fetch reads the posting.

- Measured 2026-10-02: a store held 18 outages as postings, never read again, 14 of them Greenhouse 502 and 503 pages from two outages.
- `ERR_BLOCKED_BY_CLIENT` is left out: Brave's Shields block those pages on every fetch.
- The navigation's error, not the page text: Chromium's DNS failure page names `DNS_PROBE_POSSIBLE` and no `ERR_` code, while `Page.navigate` returns `net::ERR_NAME_NOT_RESOLVED`.
- A posting that never recovers is fetched again by every run that lists it, up to the fetch cap, and site health never shows it, since site health counts stored postings only. A server that never answers costs the 35 s navigation bound each run.
- Re-check: `pnpm exec vitest run --config vitest.e2e.config.ts tests/e2e/outage.test.ts`.

## The captcha solver

`BOT_BYPASS_MODE=auto` (the default) sends the challenged tab's target id to the sidecar, which calls SeleniumBase's `tab.solve_captcha()`: a CDP mouse click at a fixed offset on a Cloudflare Turnstile, reCAPTCHA, Incapsula hCaptcha or Friendly Captcha widget. `handleBotChallenge` reaches it after a navigation; `ctx.solveChallenge` reaches it mid-sweep with the tab id that survives a profile rotation.

- The solve never takes the foreground. SeleniumBase calls `tab.bring_to_front()` before clicking, and the sidecar swaps that for a no-op around the call; with the target tab not even active, the click still landed (measured 2026-09-20). If a future version does need the front, the page will not clear and the manual fallback takes it.
- A `true` return means "clicked", not "cleared": reCAPTCHA answers the click with an image grid, and nothing in SeleniumBase solves image grids. `autoResolve` polls the page for `AUTO_CLEAR_TIMEOUT_MS` and hands a challenge still there to the manual wait, which puts the human on a grid that is already open.
- The browsers are muted except while a challenge waits (`withSoundOn`), so the user hears an audio captcha and no page's autoplay. CDP has no tab mute and `--mute-audio` cannot be lifted at runtime, so the audio extension holds the state, driven through its own page: its MV3 worker sleeps after about 30 s idle and its CDP target goes with it.
- Human-like input (`humanClick`, `humanType`, `humanScroll`) takes its mouse paths from `path()` in the ghost-cursor package: bezier curves with Fitts's law step counts, the pure-path export only, cast to `Point[]` since the timestamps are unused. CDP dispatches the events, so there is no Puppeteer dependency.

## A run may not take the user's focus

The one exception is `BOT_BYPASS_MODE=manual`, which fronts the challenged tab, raises the window and sends a desktop notification, because a human has `BOT_MANUAL_TIMEOUT_MS` to solve the captcha. `Page.bringToFront` and `Target.activateTarget` both call `Browser::ActivateContents`, which activates the window, and a compositor honouring activation requests takes the keyboard with it. So:

- `revealChallengeTab` no-ops unless the mode is manual. Its callers reach it for a tab the `finally` closes moments later, and an automatic solve is no reason to interrupt anyone.
- `BOT_FOCUS_TAB=false` fronts nothing at all. The wait still runs and a challenge can still lift by itself. The e2e suite sets it.
- Raising the window is two paths, because Wayland forbids a client raising its own: `wmctrl` on X11, `hyprctl` on Hyprland targeting the browser pid found from the debug port, nothing else on Windows and macOS, and the neko tab in the container, where the browser names its own pid over CDP.
- Fronting is tied to real input, not to the handler's hooks. `Input.dispatchMouseEvent` only reaches the selected tab's widget, so a run with `HUMAN_INPUT` on selects its work tab; with it off, `applyFilters` and an interactive `extract` drive synthetic DOM events and nothing is fronted. No handler sets `humanInput: true`: on Google and LinkedIn it fronted the window every run.
- On macOS a window Chromium opens itself comes up active, while one opened over CDP with `background: true` does not. The search browser relaunches at every rotation, so on macOS it starts with `--no-startup-window` (`getStartupArg`) and the sidecar opens its window in the background. The main browser still takes the focus once, at a run's start, and `pnpm start-browser` wants its window in front for a login.
- On Windows the placement flags do not decide whether a new window takes the foreground; the launching process's permission does. 23 probe launches through the sidecar all opened behind the window in use, while a `pnpm fetcher` typed in a terminal took it (2026-10-06).

## Window placement

A newly launched window is placed by the compositor, which no CDP call or Chromium flag overrides, and the search browser relaunches once per profile rotation. Each browser carries a class so a rule can pin it without touching the user's own Brave: `postingwatch-search` (`SEARCH_WINDOW_CLASS`) and `postingwatch-browser` (`BROWSER_WINDOW_CLASS`), or `WINDOW_CLASS` for both. SeleniumBase always passes `--window-position=20,54`, which is the primary monitor, so without placement every launch landed there.

- Linux under Hyprland (`HYPRLAND_INSTANCE_SIGNATURE` set): PostingWatch places nothing, and `resolveSearchWindowPlan` returns `{ useX11: false, seed: null }`; `SEARCH_MONITOR` and `SEARCH_WINDOW_POSITION` are ignored, as Hyprland ignores them and Chromium's saved bounds. Pin the search window yourself with a rule on its class: `no_initial_focus` plus a `window.open_early` hook that moves it to a chosen monitor's active workspace. The obvious spellings fail (checked on Hyprland 0.56, 2026-10-11): `monitor = "<name>"` places the window but still moves focus there; `workspace = "3 silent"` pins a workspace number, which lives on whichever monitor first created it; `no_initial_focus` holds only off the focused workspace. Keep the window native Wayland: an XWayland window asks for activation after mapping and takes the foreground despite the rule, and `focus_on_activate = false` would also stop the Google `/sorry` wall raising its window in manual mode.
- Linux under X11 or another Wayland compositor: `SEARCH_MONITOR` (an xrandr name or index) or `SEARCH_WINDOW_POSITION` with `SEARCH_WINDOW_SIZE` seeds the search window's bounds under `--ozone-platform=x11`, only until the profile remembers its own; both unset means no pinning.
- Windows and macOS: each browser opens where the user last left it, else side by side (the main browser on the left, at least 960 px wide) on the screen showing PostingWatch's terminal. The record is `data/window-main.json` and `data/window-search.json`, written by the sidecar from `Browser.getWindowForTarget` every 2 s, since a move raises no CDP event and Brave's own saved bounds cannot serve (SeleniumBase rewrites them and Brave often saves none). One file per browser, not per profile, so a rotation's next profile opens where the last one was left. A record whose centre is on no screen is ignored.
- On Windows the terminal's monitor comes from [console-monitor.ps1](./console-monitor.ps1), asked about the parent's console, because the fetcher's own console has no window and under Windows Terminal the console window is a hidden pseudo window.
- On macOS it comes from [window-list.jxa](./window-list.jxa). When Terminal.app is an ancestor it names the window whose busy tab has PostingWatch's tty, since a process Terminal is responsible for may script Terminal with no prompt; asking any other app costs an Automation prompt, which hung an ssh session 2 minutes. Other terminals get the front window of the nearest ancestor that owns one, and tmux gets no placement.

## The LinkedIn second look

`recheckClosures` runs at the end of each fetch over the notified LinkedIn postings the API names, up to `RECHECK_LIMIT` (60) per run, on one tab with the guest session wiped before each page, paced 2-3 s apart (`PACE_MS`). LinkedIn is the one board whose reader tells a closed posting apart. A wall is one rate-limited page that clears on the next request (read with no pause, 3 of 136 pages were walled; 2-3 s apart, none of 60, measured 2026-10-14), so a wall pauses 5-10 s (`WALL_PAUSE_MS`) and three in a row (`MAX_WALLS_IN_ROW`) end the pass. What a pass cannot read waits a run.

## A list reached as a detail page

`listedPostings` in [scraper.ts](./scraper.ts): a detail page whose URL names no posting (`isSpecificJobUrl` false) and whose HTML links three or more postings, read by the generic handler's `parseListPageLinks`, is a list. Its links go through the same claim and detail fetch as a board's, after the batch that found it, and the page itself is never submitted. Once the budget has taken every posting it links that the API did not hold, its read is dated (`recordListPages`, `POST /api/list-pages`); for `LIST_PAGE_RECHECK_DAYS` (3, in core's `urls.ts`) `filterLinks` skips it and `GET /api/urls` lists it as known.

- Only the Google sweep, and any handler that trusts its links, can hand a list to the detail path; a board's own list parse already drops unspecific links. The model answered `isJob: true` to a page of job cards once.
- The URL rule comes first because a posting page links "similar jobs" too, often more than three. A specific URL is never judged by what it links; two links on a slug-only URL is navigation.
- A schema.org JobPosting outranks the links. Slug-only boards' postings name no id, and without this rule they were read as lists, never submitted and re-read every run (63 pages read 1,318 times in 3 days on one board). Every checked posting carried the JSON-LD and no list page did.
- The record exists because an unrecorded list's claim lapsed with the run: 84 list pages were read 280 times in two days and the 976 postings they led to kept 0. The skip lapses so postings that appear only on it are not missed.
- A list cut short by `MAX_DETAIL_FETCHES` stays off the record, or the postings the budget left would be hidden for three days.
- The drain runs after the batch returns, not inside the callback, because a nested parallel fetch inside `forEachPageParallel` would open tabs past `workers`.

## Live browser inspection

Do not use the `chrome-devtools-mcp` tools here: the plugin ignores `--browserUrl` and launches its own blank Chrome with no session.

`pnpm start-browser [url…]` launches through the sidecar on the profile at `CHROME_USER_DATA_DIR`, opens each URL in a tab, and prints the port it bound. It stays in the foreground until the browser is closed (`waitForBrowserClose` polls CDP, since nothing announces a closed window) or Ctrl-C. A fetch attaches to the browser on `CHROME_CDP_URL` or the one recorded in `<profile>/.postingwatch-cdp` instead of launching a second.

Read the port off the running browser (`--type=` drops the renderer subprocesses, which echo the flag):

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

`Network.requestWillBeSent` is the fast way to find the AJAX endpoint behind a search that does not change the URL. Check bot-detection failures against [bot-detector.rebrowser.net](https://bot-detector.rebrowser.net/).

## Finding Telegram channels without an account

Telegram's own channel search and "similar channels" need a signed-in user account (MTProto), so discovery ([telegram-discovery.ts](./telegram-discovery.ts), started from Settings → Job sites) uses what answers a plain fetch and scores every candidate on its own preview page. Measured 2026-11-27:

- lyzem.com answers a plain fetch with channel and post search, 100 results a query. Its ranking matches words, so most candidates are learning channels, groups or dead names: 572 candidates, 216 with a preview, 5 kept beyond the seeds.
- tgstat, telemetr and telegramchannels.me answer with Cloudflare's challenge; Google and Bing return no results without a browser; DuckDuckGo's HTML endpoint answered once, then flagged the IP.
- Links between channels are mostly recruiters (44 of 45 linked names had no preview), but they do reach sister channels, so discovery follows them from every kept channel and from the channels already in the job sites.
- A post counts toward a channel only with the keyword minimum and a posting's words in an allowed language ("vacancy", "зарплата"): courses and book channels on the same stack hold the keywords too.
- The best channels in the run were the seeds (remote_frontend_jobs at 4.8 matching posts a week, opento_dev 2.2, remotejobs 0.8); the search added channels at 0.1 to 0.3. Google through the search browser, or a Telegram account, are the routes left for wider recall.
- A run seeds with every channel the job sites name, commented out or not, and always reports their numbers, worth watching or not, so the settings form shows them beside the new ones; only a kept channel's links are followed.
