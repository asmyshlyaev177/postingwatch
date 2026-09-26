# e2e suite

`pnpm test:e2e` runs the real pipeline: a scratch API per test, `pnpm fetcher` against the fixture server in [server.ts](server.ts), and a real browser. No LLM route, notifier or live file is involved. A run takes minutes, files run one at a time.

## What the harness keeps apart ([harness.ts](harness.ts))

- **Neither live config file is read.** `.env` and `settings.jsonc` hold real Telegram and OpenRouter credentials, and an env key the harness does not name would come from them. `ENV_FILE` and `SETTINGS_FILE` point at files that do not exist.
- **Each file holds its own browser on a scratch profile** (`startSuiteBrowser`). On 2026-09-23 a suite on the live profile launched and closed the browser a real fetch was attached to, and that fetch died mid-run. Runs attach through the profile's endpoint record.
- **Files run one at a time** (`fileParallelism: false` in `vitest.e2e.config.ts`): two runs on one browser read each other's tabs.
- **Nothing takes the focus.** `BOT_FOCUS_TAB=false`, while `BOT_BYPASS_MODE=auto` is the live setting, so a challenge takes the path a real run takes. Fixture challenges lift by themselves or never.

## Scenarios

- A board-shaped page goes in [scenarios/](scenarios/), registered in `server.ts` before the Vite middleware. The React app stays the generic board.
- To run a real handler, serve the page on a host naming the board. Chromium resolves any `*.localhost` to loopback and `getHandler` matches on the URL, so `arc.dev.localhost` is arc.dev to it. The host is also the site's name in the site-health report, which the tests read as the dashboard does.
- The Google sweep takes its search page from `GOOGLE_SEARCH_URL`; `scenarios/google.ts` serves one with a `/sorry` wall.
- State a scenario needs across visits (a challenge's pass count) lives in the server and is reset per test, because the suite browser keeps cookies between tests.
- Postings have to fingerprint apart, or the classifier merges them as reposts and a test reports one missing. `description()` draws each posting's own text, and `tests/e2e-fixtures.test.ts` checks every pair in `pnpm test`.
- Assert first the precondition that makes a test mean something, as the Indeed test checks the two searches overlapped. Without it a fix and a regression look the same.
- A new test is proved by reverting the fix it guards and watching it fail.
