# e2e suite

`pnpm test:e2e` runs the real pipeline: a scratch API per test, `pnpm fetcher` against the fixture server in [server.ts](server.ts), and a real browser. No real LLM route, notifier or live file is involved. Files run side by side, seven at a time (`maxWorkers` in `vitest.e2e.config.ts`), so a run takes about as long as its longest file: 140 s on 2026-09-28, against 759 s one file at a time; 470 s on 2026-10-23 before the sweep's pauses were scaled down (google-paging.test.ts alone took 346 s), 263 s after.

## The model, when a test needs one

- [model-outage.test.ts](model-outage.test.ts) points the model at `startFakeModel()`, a stand-in on localhost that answers `{"isJob": true}`, holds a call open until `LLM_TIMEOUT_MS` (1.5 s in `modelEnv`) gives up, or answers 400 "not a valid model ID" as OpenRouter does for a mistyped name.
- A run started from the dashboard (`POST /api/fetch/run`) is kept in flight by the walled posting of `/pitfalls/challenge/jobs` with `BOT_MANUAL_TIMEOUT_MS` raised: the model has to count as down while it runs.
- The dashboard is read from source (`startDashboard`, Vite, `/api` proxied to the scratch API), never from `dist`, which the live APIs serve. It is read in a second suite browser: every run closes every tab in the browser it fetches with, at its start and its end.
- [onboarding.test.ts](onboarding.test.ts) is the wizard through both screens, one API per test: a first run (merged prompt and the shipped sites set, no key, so `/api/health` asks for setup), a declined one, a model the provider does not know, a draft the model never answers (`LLM_TIMEOUT_MS` 1.5 s), and an answer that is not settings. The stand-in answers every call with one drafted product search, which serves the connection test too (it reads only that no error came back); a test swaps the answer through a `let`. It types into React's inputs through the prototype's value setter, since a plain assignment does not reach React's state.
- `modelEnv` sets `LLM_RETRY_MS` to 2 s. A job waits out the whole wait between tries whatever wakes the queue, so at the 30 s default the down-model test alone would take a minute longer. The file ran in 41 s on 2026-09-28.

## What the harness keeps apart ([harness.ts](harness.ts))

- **The live settings file is not read.** `settings.jsonc` holds real Telegram and OpenRouter credentials, and an env key the harness does not name would come from it. `SETTINGS_FILE` points into the scratch data dir; the API seeds the settings file there from the quiet environment, which outranks any file.
- **No run walks the default job sites**, which are real boards. `quietEnv` blanks `JOB_SITES`, `runFetch` hands each run its list, and a run started from the dashboard takes the API's: a test that changes it mid-way saves it through `PATCH /api/settings`, as `model-outage.test.ts` does.
- **Each file holds its own browser on a scratch profile** (`startSuiteBrowser`). On 2026-09-23 a suite on the live profile launched and closed the browser a real fetch was attached to, and that fetch died mid-run. Runs attach through the profile's endpoint record.
- **Nothing is shared between files, so they run side by side.** Each file has its own browser, fixture server and Vite cache (`privateViteCache`), and each test its own API. Tests within a file share its browser, and two runs on one browser read each other's tabs, so they go one at a time. A file that grows long is split, since the longest file sets the length of the run.
- **Ports are taken where no file running alongside can take them first.** An in-process server listens on port 0 (`listenOnFreePort`). An API process gets a port picked ahead, so `spawnApi` waits for that process's own "listening" line and tries another port if it exits instead: asking `/api/health` could reach another file's API.
- **The Google sweep's pauses are scaled down** (`SEARCH_PACE_SCALE` 0.05 in `quietEnv`): at full pace the 33 queries' settle and between-query pauses alone cost about 125 s per sweep, and the paging file runs two. Wall and navigation polls are not scaled.
- **Nothing takes the focus.** `BOT_FOCUS_TAB=false`, while `BOT_BYPASS_MODE=auto` is the live setting, so a challenge takes the path a real run takes. Fixture challenges lift by themselves or never.
- **No window opens on the monitor in use.** Every browser the suite opens is `--class=postingwatch-e2e` (`WINDOW_CLASS` in `quietEnv`), and a desktop rule places it. On the development machine it is the Hyprland hook in [packages/fetcher/src/CLAUDE.md](../../packages/fetcher/src/CLAUDE.md) that moves the window to HDMI-A-1's visible workspace before it maps: a full run on 2026-09-29, under an earlier workspace-number rule, opened 18 windows there and moved the focus none. Without a rule, each opens wherever the focus is.

## Scenarios

- A board-shaped page goes in [scenarios/](scenarios/), registered in `server.ts` before the Vite middleware. The React app stays the generic board.
- To run a real handler, serve the page on a host naming the board. Chromium resolves any `*.localhost` to loopback and `getHandler` matches on the URL, so `arc.dev.localhost` is arc.dev to it. The host is also the site's name in the site-health report, which the tests read as the dashboard does.
- The Google sweep takes its search page from `GOOGLE_SEARCH_URL`; `scenarios/google.ts` serves one with a `/sorry` wall. The URL's mode segment picks how it behaves:
  - `lifts`: the wall clears itself 5 s after a launch's first query, as a solved wall did on most runs; its pass is a cookie, so a launch meets it once.
  - `holds`: the wall never clears; without a pool the sweep stops and the site reads as bot-blocked.
  - `holds-first`: only the first browser launch meets a wall, and it never clears, so a pool's timeout rotation has a clean profile to move to (2026-10-23, a wall outlasted 60 s).
  - `soft`: the first launch gets Google's "did not match any documents" for every query, as a soft-blocked profile did on 2026-10-23, and no wall.
  - A launch is told apart by a cookie set on its first visit. The first launch is the bad one only until another launch has visited, because the periodic rotation may relaunch it later and the test is about moving off it once.
  - lever's query has three pages of results with a `#pnnext` link, then a fourth with none, so paging and its stop rule run for real. Every other query lists one PDF, which the sweep never claims, so a normal launch never reads as soft-blocked.
- Apply forms are read in Node, not in the browser. [apply-forms.test.ts](apply-forms.test.ts) serves each vendor's form on `<vendor host>.localhost`, because the fetcher asks for a form on the posting's own origin (Greenhouse: `boards-api` beside it) and reads a `.localhost` suffix as the vendor's host. Node reaches those names only where the system resolver answers `*.localhost` (systemd's nss-myhostname here, checked 2026-10-15).
- Every Ashby posting the suite serves asks the apply-forms scenario's GraphQL route for its form. A posting that scenario does not list gets Ashby's answer for a closed one, so other files see no form and no warning.
- State a scenario needs across visits (a challenge's pass count) lives in the server and is reset per test, because the suite browser keeps cookies between tests.
- Postings have to fingerprint apart, or the classifier merges them as reposts and a test reports one missing. `description()` draws each posting's own text, and `tests/e2e-fixtures.test.ts` checks every pair in `pnpm test`.
- Assert first the precondition that makes a test mean something, as the Indeed test checks the two searches overlapped. Without it a fix and a regression look the same.
- A new test is proved by reverting the fix it guards and watching it fail.
- A race that shows only under the whole suite's load is forced in the test rather than waited for. The refusal test sends the stopped run's own report after the refusal, which the suite hit in 1 run of 4 on 2026-09-29.
