# Fetcher internals

One run, `runOnce` in [run.ts](./run.ts): `api.checkApi()` → `runAllSites`
([scraper.ts](./scraper.ts), parallel workers, `config.scrapeWorkers`) → per
site `scrapeSite` → `extractPageContent` ([browser.ts](./browser.ts)) →
`handler.applyFilters?` → `handler.interactiveExtract?` → `pageExtractor`
(in-page) → `handler.parseListPageLinks?` → `api.filterLinks` (the API claims
the unseen links) → details in parallel (`forEachPageParallel`) →
`factsFromPage` (the handler's `parseWorkType` / `parseLocation` /
`shouldSkipDetail` / `parseDetailPage`) → `api.submitJob`. At the end
`recordRun` (site health), the second look ([recheck.ts](./recheck.ts): the
guest pages of the LinkedIn postings `/api/rechecks` names, over plain HTTP,
three seconds apart and sixty a run, ending at the first empty page or sign-in
wall) and the login/bot walls, which the fetcher reports itself.

This file covers the subsystems whose reasoning is not visible from the code:
how the browser is launched, the stealth shim and the tab behaviour it depends
on. Per-board parsing lives in [handlers/CLAUDE.md](./handlers/CLAUDE.md), the
ATS vendor reader in [ats/CLAUDE.md](./ats/CLAUDE.md).

## The browser is launched by SeleniumBase, driven by CDP here

[sidecar.py](../../browser-sidecar/sidecar.py) is a Python child of the run: it
calls SeleniumBase CDP Mode to launch each browser and reports the
remote-debugging endpoint, which [sidecar.ts](./sidecar.ts) hands to the rest of
[browser.ts](./browser.ts). Launch, stealth and profile choice are SeleniumBase's.
Tabs, extraction, waits and human input stay here over `chrome-remote-interface`,
which speaks the same protocol to the same browser, so porting them to Python
would buy nothing the protocol does not already give.

The sidecar dies with the run and takes its browsers with it: `shutdownSidecar`
on the way out of a fetch, stdin EOF otherwise, and failing both, a watchdog on
the owner's pid — `uv run` can outlive the run holding the pipe open, which left
a browser running for minutes. That is also why `pnpm start-browser` and
`pnpm open-sites` stay in the foreground while you log in.

The launch call must name the binary. Without one SeleniumBase picks its own
default, which is Chrome, and the fingerprint defence here is Brave's.

Four things about the SeleniumBase call are load-bearing, each read out of its
source rather than its docs:

- **`headed=True` is mandatory.** On Linux it otherwise starts an Xvfb virtual
  display, which would hide the window a `BOT_BYPASS_MODE=manual` challenge has
  to be solved in.
- **The port is SeleniumBase's to choose.** A port passed alone is discarded for
  `util.free_port()`, and a host *and* port together mean "attach to that" rather
  than "launch on that". `resolveCdpEndpoint` reports back whatever it bound, and
  `CHROME_LAUNCH_PORT` is gone because nothing could honour it.
- **`findBrowserBinary()` must return an absolute path.** SeleniumBase stats the
  binary instead of resolving it on PATH the way the old `spawn()` did.
- **A supplied profile is never deleted** — only a `mkdtemp` one SeleniumBase
  made itself. It does replace `<profile>/Default/Preferences` with its own
  defaults on every launch (`Config.__init__` in `cdp_driver/config.py`), so
  copy a profile you cannot afford to lose, and never write a pref there for
  the launch to read.

### What the sidecar launches with

SeleniumBase's own defaults carry `--no-first-run`, `--no-default-browser-check`
and the three that matter most here: `--disable-background-timer-throttling`,
`--disable-backgrounding-occluded-windows` and `--disable-renderer-backgrounding`.
An occluded window has its renderer backgrounded and its timers throttled to
~1/min, which stalls hydration in parallel detail tabs, so check those three are
still in `Config._default_browser_args` after a SeleniumBase upgrade.

`launchVisibleBrowser` adds only what those miss: the two crash-bubble
suppressors, `--disk-cache-size`/`--media-cache-size`, `--class`,
`--load-extension`, the ozone platform and the window seed. It passes neither
`--user-data-dir` nor `--remote-debugging-port`, which SeleniumBase sets from the
sidecar call, and its window flags come last so they win on last-flag-wins.

### The captcha solver clicks, and that is all it does

`BOT_BYPASS_MODE=auto` sends the challenged tab's target id to the sidecar,
which calls SeleniumBase's `tab.solve_captcha()` on it. Two entry points reach
it: `handleBotChallenge` after a navigation, and `ctx.solveChallenge` for a
handler that hits a wall mid-sweep, which passes the tab id that survives a
profile rotation rather than the one the sweep started on. That method recognises
Cloudflare Turnstile, reCAPTCHA, Incapsula hCaptcha and Friendly Captcha, and
clicks the widget with a CDP mouse event at a fixed offset. No PyAutoGUI and no
real cursor, but reCAPTCHA and hCaptcha are activated first, so it can take the
window.

**The solve never takes the foreground.** SeleniumBase calls
`tab.bring_to_front()` before clicking reCAPTCHA, hCaptcha and Incapsula, which
raises the user's window; the sidecar swaps that for a no-op around the call and
restores it after. Measured 2026-09-20: with the target tab not even the active
one, the click still landed — the reCAPTCHA challenge went from
`visibility=hidden height=150` to `visibility=visible height=580`. If a future
version does need the front, the page simply will not clear and the manual
fallback takes it, so this fails safe.

**A `true` return means "clicked", not "cleared".** Measured 2026-09-20 against
`seleniumbase.io/apps/recaptcha`: the click landed, reCAPTCHA answered it with
an image grid, and `#g-recaptcha-response` stayed empty while a control tab
proved the page never passes itself. `seleniumbase.io/apps/turnstile` passed on
its own before any click, on the first 300ms poll. So `autoResolve` never trusts
the return value: it polls the page afterwards and hands over to the manual wait
if the challenge is still there, which puts the human on an image grid that is
already open. Nothing in SeleniumBase solves image grids.

**A solve is bounded in the sidecar too, at 45 s.** The sidecar runs one command
at a time, and a solve on a tab that another extraction had closed never answered.
The Node side gave up at 60 s while the sidecar kept waiting, so the search
browser's close and relaunch queued behind it and the Google sweep stopped
(2026-09-21 11:04, 2026-09-22 17:02). The bound sits under the Node side's so the
reply still arrives; `test_sidecar.py` checks the pair.

Profile rotation stays this file's loop rather than a SeleniumBase feature:
Chrome allows one instance per profile dir, so `rotateSearchProfile` closes the
live browser and the next resolve launches on the dir it picked.

## Stealth is subtraction, not addition

[stealth.ts](./stealth.ts) drives a **real, headful Brave/Opera profile**, which
already ships correct, internally consistent fingerprints — WebGL, devices,
plugins, `chrome.*`. Overwriting those with JS stubs, which is what an
anti-headless shim does, manufactures exactly the inconsistencies modern scorers
(reCAPTCHA Enterprise, DataDome) flag automation on. So none of them are touched.

- **Fingerprint defense belongs to Brave's farbling/Shields**, which looks like
  millions of real users rather than a patched bot.
- **`navigator.webdriver` needs no flag now.** CDP Mode attaches no WebDriver at
  all, so there is nothing to hide: a launched Brave reports `webdriver: false`
  with no own-property on the `navigator` instance, measured 2026-09-20.
- **One artifact is left to patch.** CDP and extension injection leak
  own-properties onto the `navigator` *instance*, where real Chrome exposes them
  via `Navigator.prototype` only. That is the whole shim.
- **The script runs in every frame.** `addScriptToEvaluateOnNewDocument` fires in
  third-party challenge frames too, and patching globals inside a reCAPTCHA or
  Turnstile frame breaks it.

## An unbounded CDP evaluate stalls the whole run

A renderer stuck in a loop answers no `Runtime.evaluate` at all, and every
readiness poll here is `while (Date.now() < deadline) { await evaluate(...) }` —
a loop that cannot re-check its deadline while one await hangs. Measured
2026-09-20: a run stopped dead on a LinkedIn `/jobs/view/` tab stuck loading, and
the fetcher process sat idle rather than exiting, which also meant `reportWalls`
never ran and the four login walls that run hit were never sent to Telegram.

So `evaluateIsolated` carries `EVALUATE_TIMEOUT_MS` itself, and the raw
`Runtime.evaluate` helpers in [browser.ts](./browser.ts) (`ctx.evaluate`, the
`waitForDetailContent` poller, both in `waitForDomStable`) plus the two in
[anti-bot/human-input.ts](./anti-bot/human-input.ts) are wrapped in it. Callers
that need a tighter bound still wrap their own on top.

**Bounding them one at a time does not hold, so `forEachPageParallel` also
bounds the whole attempt.** Measured 2026-09-21 against the e2e fixture below:
one posting hit three unbounded awaits in a single load — `Page.navigate` (a
navigation commits on response headers, so a silent server never returns it),
then both raw evaluates in `waitForDomStable`, then `handleBotChallenge` after
it. Each bound moved the hang to the next await rather than ending it. The phase
budgets are the backstop over all of them; the inner bounds stay because they
keep the common case fast and name the step in the log.

`listTargets` is the same story on the teardown path: every `/json/list` read
goes through it, because Node's HTTP client has no default timeout and a browser
that accepts the socket and answers nothing would hang `closeAllTabs` — which
runs in a `finally`, after the postings are already fetched.

**Each phase's budget is a sum of what it wraps, not a round number**, and the
attempt is bounded in three of them rather than one — load, challenge, extract —
because one term is a human. `BOT_MANUAL_TIMEOUT_MS` is how long a manual
captcha solve may take, and folding it into a single budget bought every
ordinary posting a wait nobody was going to use: a wedged tab then took 165s to
spot rather than the load phase's 65s. The challenge budget is spent only when a
challenge is actually on the page.

A timeout in **any** phase still closes the tab, the challenge one included. An
unsolved captcha does not reach that: `manualResolve` returns false inside its
own budget, the page text stays a challenge page, and `isBotPage` marks the
posting bot-blocked the ordinary way. Blowing the challenge budget means
something stopped answering, which is the same verdict as anywhere else.

Two rules follow, both load-bearing:

- **A tab that blew a long bound is wedged, not slow**, so it is closed rather
  than handed the next URL — a renderer that stopped answering never starts
  again, and reusing it spends the bound once per remaining URL. Only the
  navigate and attempt bounds mean this; a 5s extract timeout is a slow page.
- **A worker whose tab is dropped opens another** and keeps draining the queue.
  It used to exit, which stranded every URL left when it was the last worker.

`pnpm test:e2e` re-checks it: the fixture server serves one posting that never
answers and one that commits, then blocks its renderer mid-stream, and the test
asserts the run reaches `schedulerDone`. Both shapes hung the run before this.

## A running browser has to be findable, or a run can never recover

SeleniumBase picks the debugging port, so a live browser's address exists only
in the memory of the process that launched it. Lose that and there is no way
back: Chrome refuses a second instance on a profile dir another one holds, so
the relaunch fails however often it is retried. Measured 2026-09-21 — one
`WebSocket is not open: readyState 3` on a detail page made `scrapeSite` drop
the cached endpoint, and the run spent the rest of its life asking for launches
that could not succeed, on a browser sitting healthy at a port nothing
remembered. Every later run then failed at startup the same way.

So `launchVisibleBrowser` writes `<profile>/.jobbot-cdp` after a launch, and
both resolvers probe it before launching. A stale record costs one refused
probe and then an ordinary launch, so nothing has to clean it up. Only jobbot
writes that file, which is what keeps the rule above — never adopt a browser
SeleniumBase did not launch — intact.

Two things make this worse than a single failed launch, and both are why the
symptom is "the whole run stopped":

- **The sidecar reads one command at a time.** `_read_commands` awaits each
  `_dispatch`, so a launch blocked inside `cdp_util.start()` holds up every
  later command — the search browser's launch included. One impossible launch
  stalls everything, which is how a detail-page socket error ended a run that
  still had 30 sites to go.
- **`closeAllTabs` resolves the endpoint too**, from `runAllSites`' `finally`.
  So a cleared cache takes the run down after the postings are fetched, not
  when the error happened.

## A list page always opens its own tab

`extractPageContent` used to adopt any open tab with the same origin and path, a
leftover of the single-worker scraper that reloaded the user's own tabs. All four
Indeed searches use `/jobs`, so with three site workers a second search drove the
first one's tab. Both read one result page, and on 2026-09-23 the W-8BEN and Deel
searches were never read at all. Whichever finished first closed the tab under
the other's captcha solve, which is the hang in the solver section above. The
e2e suite forces that overlap (`tests/e2e/scenarios/indeed.ts`).

## A tab reset closes tabs even when it cannot open the blank one

`resetTabsAt` opens a blank tab before closing the rest, so the browser is never
momentarily tabless and exiting. That close now sits in a `finally`: it used to
follow the open, and `withTimeout` does not cancel, so a bound below
`newBackgroundTab`'s own worst case turned a healthy-but-slow open into a reset
that closed nothing and still landed its tab a moment later. Every cycle added
one. `BLANK_TAB_BUDGET_MS` is held above that worst case for the same reason.
With no blank at all the oldest page stays open — closing the last one exits the
browser. It is the only path that closes a search-browser tab, so the guard
belongs there and not in any caller.

## Every launch starts with one blank tab

With the Preferences SeleniumBase writes, Brave reopens the last session's tabs
at launch. A rotation relaunches a search profile mid-sweep and no tab reset
follows, so by 2026-09-24 each search profile came back with every tab it held
when last stopped, two more per use (eight on one), and each restored results
page sent its Google query again. `launchVisibleBrowser` therefore deletes
`Default/Sessions` before every launch, the main browser's included, which
leaves nothing to reopen. Cookies, history and cache stay, so logins survive and
a search profile keeps its age; `pnpm start-browser` opens one blank tab too.
No pref can do this, because the launch replaces the Preferences file: the
`restore_on_startup = 5` written for it stopped working when the sidecar arrived
on 2026-09-21. `tests/e2e/search-browser.test.ts` rotates back onto a real
profile, and `cdp-endpoint.test.ts` checks the main browser's launch.

## Background tabs are throttled, and that reads as a broken page

Chrome throttles timers, RAF and paint in background tabs. Under parallel detail
fetches an SPA then serves skeleton HTML — the description never hydrates and the
scraper sees ~1300 chars of chrome, which fails the downstream length and language
checks. `installStealth` therefore forces the tab to report foreground, focused
and visible (`Emulation.setFocusEmulationEnabled`, `Page.setWebLifecycleState`),
so every parallel tab hydrates at full speed. Both calls fail silently on older
Chromium builds.

This is also why a run must not take the user's focus to fix hydration: the
overrides make a *background* tab behave, so nothing needs to be fronted. The
one exception is below.

## Blocked-page detection has two tiers and one owner

`isBotPage` ([anti-bot/bot-bypass.ts](./anti-bot/bot-bypass.ts)) is the single
verdict, called from both the list-page path and the detail-fetch path, so a page
that looks blocked in one place looks blocked everywhere. One strong marker
(a vendor host) flips it; weak phrases need two, because each appears in ordinary
prose. Both tiers and their false-positive guards are pinned by
[bot-bypass.test.ts](../tests/bot-bypass.test.ts).

Aggregators set `skipTextBlockCheck`, which drops the *phrase* heuristics only —
their SERP snippets carry "join to apply" and similar. The cross-origin auth
check and the bot check still run.

## A run may not take the user's focus

One exception: `BOT_BYPASS_MODE=manual` ([anti-bot/challenge.ts](./anti-bot/challenge.ts))
fronts the challenged tab, raises the window and sends a desktop notification,
because a human has 60s to solve the captcha. Everything else runs in background
tabs. `BOT_BYPASS_MODE=auto` is the same exception by a shorter route:
SeleniumBase activates the tab before clicking a reCAPTCHA or hCaptcha widget,
and it falls back to the manual wait whenever the click does not clear the page.
It is not the default for that reason. (Modes are `off | auto | manual`, default
`manual`.)

Raising the window is two paths, because Wayland forbids a client raising its
own: `Page.bringToFront` only selects the tab, so under Hyprland `hyprctl`
is told instead, targeting the browser pid resolved from the debug port. `wmctrl`
is the X11 path and cannot serve the Wayland one.

`Page.bringToFront` and `Target.activateTarget` are not tab-local: both call
through to `Browser::ActivateContents`, which activates the window, and a
compositor honouring activation requests (Hyprland's `focus_on_activate`) takes
the keyboard with it. So:

- **`revealChallengeTab` no-ops unless the mode is manual.** Three call sites in
  [browser.ts](./browser.ts) used to front the tab unconditionally, for a tab the
  `finally` block closes moments later. It is still the only front on that path
  under `BOT_BYPASS_MODE=auto`, but only because the sidecar suppresses
  SeleniumBase's own `bring_to_front()` around `solve_captcha()` (above). An
  automatic solve is not a reason to interrupt anyone; the manual fallback is.
- **`BOT_FOCUS_TAB=false` fronts nothing at all.** The wait still runs and a
  challenge can still lift by itself. It is for runs nobody watches; the e2e
  suite sets it.
- **Fronting is tied to real input, not to the handler's hooks.** CDP
  `Input.dispatchMouseEvent` only reaches the selected tab's widget, so a run
  with `HUMAN_INPUT` on selects its work tab; with it off, `applyFilters` and
  `interactiveExtract` drive synthetic DOM events instead and nothing is fronted.
  The `humanInput: true` overrides on the Google and LinkedIn handlers are gone
  for that reason — they made every run grab the foreground, twice for LinkedIn
  and once per Google board.
- **A background tab that falls back to `CDP.New` is a foreground tab.**
  `Target.createTarget` throws a transient `500` on the browser-level connect
  under load — 3 times in one run, 2 in the next — and the HTTP `/json/new`
  fallback opens in front, raising the window on whatever site drew it
  (euremotejobs, 2026-09-20). The connect is retried 3 times for that reason,
  and taking the fallback now logs at `warn` rather than `debug`.
- **A newly launched browser window is placed and focused by the compositor**,
  which no CDP call or Chromium flag can override. The search browser relaunches
  once per profile rotation (`SEARCH_PROFILE_COUNT` > 1, plus mid-run
  rotations), so on a tiling compositor it landed on the focused monitor 5-6
  times a run. Hence `SEARCH_WINDOW_CLASS` ([browser.ts](./browser.ts)): the
  search browser launches as `--class=jobbot-search` so a rule can pin that one
  window without touching the user's own browser — both are Brave. On the
  development machine (Hyprland 0.56, Lua config):

  ```lua
  o.window("^(jobbot-search)$", { workspace = "3 silent", no_initial_focus = true })
  ```

  The main browser launches as `--class=jobbot-browser` (`BROWSER_WINDOW_CLASS`)
  for the same reason, so a session-restore tool can leave both jobbot browsers
  out by class instead of reopening them at login. On the development machine
  that is `hl.env("OMARCHY_LAST_SESSION_EXCLUDE", "jobbot-search,jobbot-browser,omacal")`
  in `~/.config/hypr/hyprland.lua`.

  Each half of that was measured, and the obvious spellings do not work:

  - **`monitor = "<name>"` places the window but still moves focus** to that
    monitor, `no_initial_focus` or not — with `no_focus` added, focus landed on
    whatever else lived there. Only the WORKSPACE form takes `silent`, which is
    the flag that means "place it, change nothing else". Workspace 3 is
    HDMI-A-1's on this machine.
  - **Native Wayland, not XWayland.** `--class` is the app_id there too, so the
    rule still matches, while an XWayland window asked to be activated a few
    seconds after mapping and took the foreground regardless of the rule.
    Blocking that with `focus_on_activate = false` also blocks the Google
    `/sorry` wall from raising its window, which manual mode wants; on native
    Wayland the silent workspace holds and activation can stay enabled.
  - **`SEARCH_MONITOR` and its `--window-position` seeding do nothing here.**
    Hyprland ignores both, as it does Chromium's own saved bounds; on this
    machine `xrandr` is not even installed, so the seeding had silently degraded
    to a no-op long before. `resolveSearchWindowPlan` returns
    `{ useX11: false, seed: null }` under Hyprland for exactly these reasons.

## An injected function may not name an inner function

`pageExtractor` and each handler's `extractLinks` run in the page as their own
source (`fn.toString()`). tsx compiles with esbuild's `keepNames`, which wraps
every named inner function in `__name()`, a helper the page does not define: the
evaluate throws and the page reads as empty. Measured 2026-09-25 with tsx 4.21.
Inline arrows passed to `map` or `forEach` get no name and are fine, which is why
the page text is built by a loop over a stack. Vitest's transform does not add
`__name`, so `tests/page-extractor.test.ts` asks tsx for the source itself.

## Live browser inspection

> **Do not use the `chrome-devtools-mcp` tools here.** Despite the
> `--browserUrl` flag in the MCP config, the plugin ignores it and launches its
> own blank Chrome, so anything you navigate or evaluate lands in a fresh
> profile with no session — not in the browser the scraper drives. Use the CDP
> boilerplate below.

`pnpm start-browser` launches through the SeleniumBase sidecar on the profile at
`CHROME_USER_DATA_DIR` and **prints the port it bound**. Login cookies and site
sessions survive restarts because the profile is persistent. It stays in the
foreground and Ctrl-C closes the browser — the sidecar is a child of that
command and the browser a child of the sidecar, so leave it running while you
log in. A browser already listening on `CHROME_CDP_URL` is attached to instead
of launching a second one; nothing else is auto-adopted, because a browser
SeleniumBase did not launch does not carry its stealth.

**Never assume 9223** — SeleniumBase picks a free port. Read it off the running
browser (`--type=` drops the renderer subprocesses, which echo the flag):

```bash
pgrep -af remote-debugging-port | grep -v -- '--type=' \
  | grep -o 'remote-debugging-port=[0-9]*' | cut -d= -f2 | sort -u

PORT=<the port from above>
curl -s http://localhost:$PORT/json/version | python3 -c "import sys,json; print(json.load(sys.stdin)['Browser'])"
# → "Chrome/153..."  (Brave reports a Chrome build string). Connection refused → pnpm start-browser
curl -s http://localhost:$PORT/json | python3 -c "import sys,json; [print(t['type'], t['url'][:80]) for t in json.load(sys.stdin)]"
```

To run JS in the live browser, save this as `/tmp/inspect.mjs` and run it with
`node /tmp/inspect.mjs`:

```js
import { execSync } from 'node:child_process';
import CDP from './node_modules/chrome-remote-interface/index.js'; // run from the repo root

function findPort() {
  const ports = execSync(
    `pgrep -af remote-debugging-port | grep -v -- '--type=' | grep -o 'remote-debugging-port=[0-9]*' | cut -d= -f2 | sort -u`,
    { encoding: 'utf8' },
  ).trim().split('\n').filter(Boolean);
  if (!ports.length) throw new Error('No browser found — run: pnpm start-browser');
  return Number(ports[0]);
}
const port = findPort();
const host = '127.0.0.1';

// Attach to an existing tab: its session cookies are already loaded, while a
// new tab hits LinkedIn's bot check on a freshly started browser.
const pages = await (await fetch(`http://${host}:${port}/json`)).json();
const tab = pages.find((t) => t.type === 'page' && t.url.startsWith('https://'));
if (!tab) throw new Error('No logged-in tab — navigate to the site manually first');
const c = await CDP({ host, port, target: tab.id });
const { Page, Runtime, Network } = c;
await Promise.all([Page.enable(), Network.enable()]);

await Page.navigate({ url: 'https://...' });
await Page.loadEventFired();
await new Promise((r) => setTimeout(r, 3000)); // SPA render

const { result } = await Runtime.evaluate({ expression: `document.title`, returnByValue: true });
console.log(result.value);

await c.close();
```

`Network.requestWillBeSent` is the fast way to discover AJAX endpoints when
"click search" doesn't change the URL. Keep one-off inspection scripts in
`/tmp/` and delete them after. Bot-check failures can be checked against
[bot-detector.rebrowser.net](https://bot-detector.rebrowser.net/).
