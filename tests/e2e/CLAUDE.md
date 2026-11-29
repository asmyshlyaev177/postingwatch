# e2e suite

`pnpm test:e2e` runs the real pipeline against fakes: a scratch API per test, `pnpm fetcher` against the fixture server in [server.ts](server.ts), a real browser per file on a scratch profile, and a stand-in model on localhost where a test needs one. No real model route, notifier, job board or live file is touched. Files run side by side (`maxWorkers` in `../../vitest.e2e.config.ts`), so a run takes about as long as its longest file: 263 s on 2026-10-23 with the sweep's pauses scaled down, against 759 s one file at a time.

| Concern | Where |
| --- | --- |
| scratch API, suite browser, fake model, fake Telegram, dashboard from source, the quiet environment | [harness.ts](harness.ts) |
| the fixture server: generic React board, hanging and walled pages, the scenarios | [server.ts](server.ts), [fixture-app/](fixture-app/) |
| board-shaped pages, one file per board or behaviour | [scenarios/](scenarios/) |
| the Google search page and its `/sorry` wall, in four modes | [scenarios/google.ts](scenarios/google.ts) |
| apply forms for each ATS vendor, read in Node | [scenarios/apply-forms.ts](scenarios/apply-forms.ts), [apply-forms.test.ts](apply-forms.test.ts) |
| a browser held open on a profile, as a killed run leaves it | [hold-profile.ts](hold-profile.ts) |
| the search browser shared by LinkedIn and the Google sweep | [search-browser-shared.ts](search-browser-shared.ts) |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| run one file | nothing | `pnpm test:e2e tests/e2e/<name>.test.ts` |
| browse the fixture server by hand | nothing | `pnpm e2e-server`, which prints each scenario's URL |
| add a board-shaped scenario | a `register<Board>(app)` in [scenarios/](scenarios/), called in `server.ts` before `app.use(vite.middlewares)`; serve it on `<board host>.localhost` to run the real handler | `pnpm test` (the fingerprint check in [../e2e-fixtures.test.ts](../e2e-fixtures.test.ts)), then the new test file |
| add a Google wall mode | `GoogleMode` and `IS_WALLED` in [scenarios/google.ts](scenarios/google.ts); pick it with `googleSearchUrl(base, mode)` | the `google-*.test.ts` file that uses it |
| add a vendor's apply form | a form and its host in [scenarios/apply-forms.ts](scenarios/apply-forms.ts) | `pnpm test:e2e tests/e2e/apply-forms.test.ts` |
| change what the fake model answers | `startFakeModel` in [harness.ts](harness.ts); a test swaps the answer through a `let` | [model-outage.test.ts](model-outage.test.ts), [onboarding.test.ts](onboarding.test.ts) |
| change a timeout or pace the suite runs at | `quietEnv` and `modelEnv` in [harness.ts](harness.ts) | the whole suite |

A new test is proved by reverting the fix it guards and watching it fail. Assert first the precondition that makes the test mean something (the Indeed test checks that its two searches overlapped); without it a fix and a regression look the same. A race that shows only under the whole suite's load is forced in the test rather than waited for: the refusal test sends the stopped run's own report after the refusal, which the full suite hit in 1 run of 4.

## What the harness keeps apart ([harness.ts](harness.ts))

- **The user's settings file is not read.** `settings.jsonc` holds real Telegram and OpenRouter credentials, and an env key the harness does not name would come from it. `SETTINGS_FILE` points into the scratch data dir; the API seeds the settings file there from the quiet environment, which outranks any file.
- **No run walks the default job sites**, which are real boards. `quietEnv` blanks `JOB_SITES`, `runFetch` hands each run its list, and a run started from the dashboard (`POST /api/fetch/run`) takes the API's: a test that changes it mid-way saves it through `PATCH /api/settings`, as `model-outage.test.ts` does.
- **Each file holds its own browser on a scratch profile** (`startSuiteBrowser`). A suite on a user's real profile once launched and closed the browser a real fetch was attached to, and that fetch died mid-run. Runs attach through the profile's endpoint record.
- **Nothing is shared between files, so they run side by side.** Each file has its own browser, fixture server and Vite cache (`privateViteCache`), and each test its own API. Tests within a file share its browser, and two runs on one browser read each other's tabs, so they go one at a time. A file that grows long is split, since the longest file sets the length of the run.
- **Ports are taken where no file running alongside can take them first.** An in-process server listens on port 0 (`listenOnFreePort`). An API process gets a port picked ahead, so `spawnApi` waits for that process's own "listening" line and tries another port if it exits instead: asking `/api/health` could reach another file's API.
- **The Google sweep's pauses are scaled down** (`SEARCH_PACE_SCALE` 0.05 in `quietEnv`): at full pace the settle and between-query pauses alone cost about 125 s per sweep, and the paging file runs two. Wall and navigation polls are not scaled.
- **Nothing takes the focus.** `BOT_FOCUS_TAB=false`, while `BOT_BYPASS_MODE=auto` is the shipped default, so a challenge takes the path a real run takes. Fixture challenges lift by themselves or never.
- **No window opens on the monitor in use.** Every browser the suite opens is `--class=postingwatch-e2e` (`WINDOW_CLASS` in `quietEnv`), so a desktop rule can place it. Every file opens at least one browser window, and without a rule each opens wherever the focus is.
- **The dashboard is read from source** (`startDashboard`: Vite, `/api` proxied to the scratch API), never from `dist`, which the live APIs serve. It opens in a second suite browser: every run closes every tab in the browser it fetches with, at its start and its end.

## The model, when a test needs one

- `startFakeModel()` answers `{"isJob": true}`, holds a call open until `LLM_TIMEOUT_MS` (1.5 s in `modelEnv`) gives up, or answers 400 "not a valid model ID" as OpenRouter does for a mistyped name.
- `modelEnv` sets `LLM_RETRY_MS` to 2 s. A job waits out the whole wait between tries whatever wakes the queue, so at the 30 s default the down-model test alone would take a minute longer.
- [model-outage.test.ts](model-outage.test.ts) keeps a dashboard-started run in flight with the walled posting of `/pitfalls/challenge/jobs` and `BOT_MANUAL_TIMEOUT_MS` raised: the model has to count as down while the run is live.
- [onboarding.test.ts](onboarding.test.ts) drives the wizard through both screens, one API per test: a first run (no key, so `/api/health` asks for setup), a declined one, a model the provider does not know, a draft the model never answers, and an answer that is not settings. The stand-in answers every call with one drafted product search, which serves the connection test too. It types into React's inputs through the prototype's value setter, since a plain assignment does not reach React's state.

## Scenarios

- The React app in [fixture-app/](fixture-app/) stays the generic board; anything board-shaped is a scenario. To run a real handler, serve the page on a host naming the board. Chromium resolves any `*.localhost` to loopback and `getHandler` matches on the URL, so `arc.dev.localhost` is arc.dev to it. The host is also the site's name in the site-health report, which the tests read as the dashboard does.
- The Google sweep takes its search page from `GOOGLE_SEARCH_URL`; the URL's mode segment picks how the wall behaves. `lifts`: the wall clears 5 s after a launch's first query, as a solved wall does on most runs; its pass is a cookie, so a launch meets it once. `holds`: the wall never clears; without a pool the sweep stops and the site reads as bot-blocked. `holds-first`: only the first browser launch meets a wall, and it never clears, so a pool's timeout rotation has a clean profile to move to. `soft`: the first launch gets Google's "did not match any documents" for every query and no wall, as a soft-blocked profile does.
- A launch is told apart by a cookie set on its first visit. The first launch is the bad one only until another launch has visited, because the periodic rotation may relaunch it later and the test is about moving off it once.
- `SIMILAR_REMOTE_POSTING` is a LinkedIn guest page in the guest layout: a top card with no arrangement, the description, then a "similar jobs" card titled "REMOTE - Engineer II". The `only=similar` search lists it alone, so the files that count `LINKEDIN_POSTINGS` are unchanged.
- lever's query has three pages of results with a `#pnnext` link, then a fourth with none, so paging and its stop rule run for real. Every other query lists one PDF, which the sweep never claims, so a normal launch never reads as soft-blocked.
- Apply forms are read in Node, not in the browser. [apply-forms.test.ts](apply-forms.test.ts) serves each vendor's form on `<vendor host>.localhost`, because the fetcher asks for a form on the posting's own origin (Greenhouse: `boards-api` beside it) and reads a `.localhost` suffix as the vendor's host. Node reaches those names only where the system resolver answers `*.localhost` (systemd's nss-myhostname does).
- Every Ashby posting the suite serves asks the apply-forms scenario's GraphQL route for its form. A posting that scenario does not list gets Ashby's answer for a closed one, so other files see no form and no warning.
- State a scenario needs across visits (a challenge's pass count) lives in the server and is reset per test, because the suite browser keeps cookies between tests.
- Postings have to fingerprint apart, or the classifier merges them as reposts and a test reports one missing. `description()` in [scenarios/html.ts](scenarios/html.ts) draws each posting's own text, and [../e2e-fixtures.test.ts](../e2e-fixtures.test.ts) checks every pair in `pnpm test`.
