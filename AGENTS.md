# AGENTS

Quick orientation for AI agents working on this repo. The README covers
user-facing setup; this file covers what you only learn by reading code.

**Start with [ARCHITECTURE.md](ARCHITECTURE.md)**: the one-page map of the
packages, the facts contract, the store and the invariants. Update it whenever
they change.

Per-module notes, each holding the reasons its code cannot state:

| File | Covers |
| --- | --- |
| [packages/core/src/CLAUDE.md](packages/core/src/CLAUDE.md) | gate order, the remote/geo split, LLM routing and rate limits, NDJSON logging, the store and dedup |
| [packages/api/src/CLAUDE.md](packages/api/src/CLAUDE.md) | the routes table, the zod contract, the one API address and opt-in portless |
| [packages/fetcher/src/CLAUDE.md](packages/fetcher/src/CLAUDE.md) | the run chain, SeleniumBase launch, stealth, tab throttling, window focus, live CDP inspection |
| [packages/fetcher/src/handlers/CLAUDE.md](packages/fetcher/src/handlers/CLAUDE.md) | per-board quirks, the work-type ladder, the metadata ladder, adding a site |
| [packages/fetcher/src/ats/CLAUDE.md](packages/fetcher/src/ats/CLAUDE.md) | the ATS vendor readers, poll budget, the age window |
| [tests/e2e/CLAUDE.md](tests/e2e/CLAUDE.md) | the e2e harness's isolation rules, board-shaped scenarios, adding one |
| [scripts/CLAUDE.md](scripts/CLAUDE.md) | scrubbing fixtures: what the scrubber cannot see, the local names file, mock data |

## What this is

A job-board monitor. `pnpm fetcher` walks the boards in a headful Brave that
SeleniumBase launches (driven over CDP), parses each posting with a site handler
and submits the **facts** to the API. `pnpm start` runs the **API**: an express
server with a classifier worker behind it that queues submissions, runs them
through the LLM gates, sends the digest, and serves the dashboard. The browser
extension sends the postings you scroll past on LinkedIn to the same API, as the
facts a handler would have parsed.

**The first rule of every gate: never drop a valid posting.** A few unrelated postings getting through is fine; a valid one lost is the failure that counts (Alex, 2026-10-20). When a gate, prompt or filter change trades recall for precision, keep recall: when unsure, keep the posting, and bench a change by the valid postings it loses before the noise it removes.

## Packages

```text
packages/core      @postingwatch/core — the classifier and its store: config, the SQLite
                   layer, the URL record, job intake, the queue worker, the gates,
                   the digest, the LLM client and its policy modules, the notifier,
                   the log sink and the typed events.
packages/fetcher   @postingwatch/fetcher — everything that touches a browser or a board:
                   browser.ts, sidecar.ts, stealth, anti-bot/, handlers/, ats/,
                   sites.ts, site-health.ts, scraper.ts, client.ts, run.ts.
                   Depends on core; core never depends on it.
packages/browser-sidecar
                   sidecar.py — the only Python here. A child process of the run
                   that launches each browser through SeleniumBase CDP Mode and
                   reports its remote-debugging endpoint; runs under `uv`, which
                   `pnpm start` installs, and pulls its own deps from the PEP 723
                   header. Not a pnpm workspace member.
packages/api       @postingwatch/api — contract.ts (zod schemas), server.ts (routes,
                   the dashboard bundle), live.ts (the WebSocket streams),
                   index.ts (starts the worker).
packages/dashboard @postingwatch/dashboard — React + Vite; reads everything through the API.
packages/extension @postingwatch/extension — Bedframe (Vite + crxjs) + Preact: a content
                   script reads the posting open in LinkedIn's right pane, the
                   service worker posts it to /api/jobs as site www.linkedin.com,
                   the pane gets a marker when the answer says likely ghost, the
                   search list covers the cards the classifier would drop for
                   work type, place or company (settings from /api/settings,
                   each card's place read by the API's city list over
                   /api/places), ticks the cards whose posting the API took,
                   and the popup holds the API URL and a tally.
scripts/           dev tooling; imports the packages. llm-bench/ is its own
                   workspace package (@postingwatch/llm-bench) holding the evalite
                   benches, so its evalite deps stay out of the root.
tests/e2e/         the whole pipeline against a fixture server (needs a browser).
```

Cross-package imports are `@postingwatch/core/<module>` and `@postingwatch/fetcher/<module>`
(each package exports `./*` → `./src/*.ts`; tsx and vitest read the sources). The fetcher, the dashboard and the extension import only types from
`@postingwatch/api/contract`, and the fetcher and the extension write every description
with `@postingwatch/core/html-markdown`. The extension also bundles `@postingwatch/core/utils`
(type imports only) and `@postingwatch/core/location/excluded` (the country gazetteer,
no config) to cover LinkedIn's cards by the classifier's own work-type, location
and blacklist rules, asking the API (`POST /api/places`) how the city list it cannot carry reads each card's place, and the dashboard bundles
`@postingwatch/core/health/site-problems` for the site-health problem names. Inside a
package, tests import `#src/<module>.js`.
`settings.jsonc` and `data/` live at the repo root —
`repoRoot` in `packages/core/src/config.ts` — never inside a package, so
`pnpm --filter` cwd changes nothing. `settings.jsonc` holds every setting and
the dashboard edits it; an explicit `VAR=x` in the shell still wins over it. See
[packages/core/src/CLAUDE.md](packages/core/src/CLAUDE.md).

## The facts contract

`JobFacts` ([packages/core/src/types.ts](packages/core/src/types.ts)) is what a
source submits: `url` (the listed link, the dedup key), `site`, `text` (visible
page text, a line per block), plus whatever the handler parsed — title, company,
posted, description (markdown), location, work types, skip reason, resolved URL,
bot wall (a challenge or a block).

**A source states facts; the classifier applies every policy.** The fetcher
never decides that a work type mismatches or a location is excluded — it sends
`workTypes: ['on-site']` and the API drops it, so the dashboard shows the drop and
the extension gets the same treatment for free. `skipClassification: true` is the
one exception, for status-only sites that vouch for their links.

## Pipeline

**Fetch** — one `pnpm fetcher` run lists each site, claims the unseen links
through `POST /api/links`, fetches details in parallel and submits `JobFacts`.
The chain is in [packages/fetcher/src/CLAUDE.md](packages/fetcher/src/CLAUDE.md).

**Classify** — the worker claims a pending job and runs the gate ladder in
`classify.ts`, settling it as passed, dropped, geo or merged. The order, the
remote/geo split and the LLM routing are in
[packages/core/src/CLAUDE.md](packages/core/src/CLAUDE.md).

**Notify** — submissions and verdicts restart a quiet window; when it elapses
with the queue empty, everything passed-but-unnotified goes out as one message.

## Conventions you must follow

- **Package manager: `pnpm`** (not npm/yarn). Scripts in [package.json](package.json).
- **TypeScript ESM**, NodeNext resolution. Local imports must end in `.js` even when the source is `.ts`.
- **No `any`.** ESLint enforces `@typescript-eslint/no-explicit-any: error`.
- **No unused vars** unless prefixed with `_`.
- **Don't write multi-paragraph docstrings.** Existing handlers use short, useful comments. Match that.

## The CLI and the bundle

- [scripts/postingwatch.ts](scripts/postingwatch.ts) is the one entry: `pnpm start`, `pnpm shortcut` and every child the API starts (`fetcher`, `browser`) go through its command table; `pnpm build` bundles it with esbuild into `dist/postingwatch.mjs` ([scripts/build.ts](scripts/build.ts)).
- `pnpm start` runs the bundle: [scripts/run.mjs](scripts/run.mjs) rebuilds it when any file in `dist/postingwatch.inputs.json` is newer, then loads it, so an edit or a `git pull` never runs old code. The list is esbuild's metafile without `node_modules`, plus the lockfile and `build.ts`. The installers build it through their `pnpm start --prepare`. `pnpm api`, `pnpm fetcher` and `pnpm shortcut` still run the source under tsx.
- `run.mjs` is plain JS and imports [scripts/bundle-freshness.ts](scripts/bundle-freshness.ts) through Node's own type stripping, so tsx loads only for a rebuild; that module may import nothing but `node:` builtins. Measured 2026-10-11: the API listens in ~450 ms from the bundle and ~760 ms under tsx, at ~173 MB against ~194 MB.
- A child runs the bundle when the parent is the bundle, else the CLI source under tsx (`getCommandArgv` in core's `child-process.ts`); the bundle has no tsx beside it.
- No module the CLI imports may run on `isMainModule(import.meta.url)`: in the bundle every module has the bundle's URL, so each guard fires. That is why `start.ts` and `desktop-shortcut.ts` export `main` instead.
- A file read at run time is found from `repoRoot`, never from `import.meta.dirname`, which is `dist/` once bundled. `repoRoot` is the folder holding `pnpm-workspace.yaml`, found by walking up.
- `better-sqlite3` and `node-notifier` stay outside the bundle, because each loads a binary from beside its own module; they are root `dependencies` so `dist/` resolves them.
- `tests/build.test.ts` builds the bundle and runs `api` and `fetcher` from it, which is where a package esbuild cannot carry shows up (jsonc-parser's UMD `main` did).

## Tests

`pnpm test` (vitest, one config at the root covering every package's `tests/`).
`pnpm test:sidecar` is separate and runs the Python protocol check with fake
browsers, so it needs `uv` but no Chrome. Patterns to know:

- **Mock core modules by their package specifier** from fetcher and API tests:
  `vi.mock('@postingwatch/core/config', …)`, `vi.mock('@postingwatch/core/debug', …)`.
  Vitest resolves the specifier to the same file the code under test imports.
- **`config.dataDir` is required in config mocks** — `debug.ts` joins it.
- **Fetcher pipeline tests mock `#src/client.js`** (the API) and
  `#src/browser.js`; there is no storage to mock. `filterLinks` returns
  everything as unseen by default, `submitJob` records the facts — assert on those.
- **Fake `ExtractContext`** for handler-filter tests: spy `type`/`click`/`waitFor`
  and assert the call sequence. See
  [packages/fetcher/tests/handlers/euremotejobs.test.ts](packages/fetcher/tests/handlers/euremotejobs.test.ts).
- **HTML fixtures** for `parseListPageLinks` / `parseDetailPage` live in
  [packages/fetcher/tests/fixtures/](packages/fetcher/tests/fixtures/). They are
  saved pages: never run a formatter over them.
- **No fixture or llm-bench case names a real person or company, or links a real
  posting.** A saved page carries the signed-in account, recruiters, every
  employer on it and the ids of real postings, and history keeps whatever was
  committed, so scrub before the first commit.
  `pnpm fetch-fixtures` scrubs what it saves, `pnpm scrub-fixtures <file>`
  scrubs anything else, and `tests/scrub-fixtures.test.ts` fails on a fixture
  the scrubber would still change. It cannot see names written as plain text;
  finding those is in [scripts/CLAUDE.md](scripts/CLAUDE.md).
- **`pnpm test:e2e`** starts one API per test on a scratch `DATA_DIR`, runs
  `pnpm fetcher` against the fixture server, and reads back the jobs, the site
  health report and the fetcher's NDJSON log. Each file holds its own browser on
  a scratch profile, never the live one; the rules and how to add a scenario are
  in [tests/e2e/CLAUDE.md](tests/e2e/CLAUDE.md).

Store and classifier test patterns are in
[packages/core/src/CLAUDE.md](packages/core/src/CLAUDE.md).

## What NOT to do

- Don't add a backwards-compat shim or feature flag for internal refactors. Just change the code.
- Don't make `@postingwatch/core` import anything from `@postingwatch/fetcher`. The classifier must not know what a browser or a handler is; if it needs a fact, add it to `JobFacts`.
- Don't put policy in the fetcher. A handler parses; `classify.ts` decides. The extension sends the same facts and gets the same verdicts.
- Don't put URLs on record from the fetcher. `submitJob` owns the record, in one transaction; `filterLinks` only claims.
- Don't add an in-memory queue or cache in front of the database. `claimNextJob` is atomic and the file is small. The link claims in `jobs.ts` are the one exception: coordination for a single fetch, not a record.
- Don't name a root script `fetch`: pnpm's built-in `pnpm fetch` shadows it silently. It is `pnpm fetcher`.
- Don't use the `chrome-devtools-mcp` tools here — they launch a blank Chrome instead of attaching to the scraper's browser. The CDP recipe is in [packages/fetcher/src/CLAUDE.md](packages/fetcher/src/CLAUDE.md).
- Don't commit unless explicitly asked.
- Don't run `/ultrareview` — it's user-triggered and billed.
- Don't `mkdir` the auto-memory dir at `/home/alex/.claude/projects/-home-alex-Projects-jobbot/memory/`; it already exists.

## Notes

- **Human-like cursor** uses the [ghost-cursor](https://github.com/Xetera/ghost-cursor)
  package (`path()`, not the Puppeteer `GhostCursor` class), called in
  [packages/fetcher/src/anti-bot/human-input.ts](packages/fetcher/src/anti-bot/human-input.ts).
  `path()` generates bezier curves with Fitts's law step counts — better than the
  old hand-rolled bezier. Only the pure-path export is used; CDP event dispatch
  stays local, so there is no Puppeteer dependency. It returns
  `Vector[] | TimedVector[]` — cast to `Point[]`, the timestamps are unused.
