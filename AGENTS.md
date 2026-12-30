# AGENTS

Orientation for anyone, person or coding agent, changing this repo. The README and [docs/](docs/) cover installing and running PostingWatch; this file and the per-module notes cover what you need to change it safely. `CLAUDE.md` is a symlink to this file.

**Start with [ARCHITECTURE.md](ARCHITECTURE.md)**: the one-page map of the packages, the facts contract, the store and the invariants. Keep it current when a package, table, endpoint or invariant changes.

## Where to change what

Each module has a `CLAUDE.md` with a **Changing things** table (what to edit, what to run) and the rules the code cannot state. Start from the row that matches your change.

| To | Read |
| --- | --- |
| add a job board, fix a board's parsing, change the Google sweep or LinkedIn pacing | [packages/fetcher/src/handlers/CLAUDE.md](packages/fetcher/src/handlers/CLAUDE.md) |
| add an ATS vendor (Greenhouse, Lever, Ashby...), change the poll budget or age window | [packages/fetcher/src/ats/CLAUDE.md](packages/fetcher/src/ats/CLAUDE.md) |
| change how the browser is launched, stealth, tabs, bot walls, the container, inspect a running browser | [packages/fetcher/src/CLAUDE.md](packages/fetcher/src/CLAUDE.md) |
| add a setting, a gate, a fact, a ghost signal, a store column; change the prompts, the model or the digest | [packages/core/src/CLAUDE.md](packages/core/src/CLAUDE.md) |
| change how a posting's place is read (allowed and excluded places, regions, the city list) | [packages/core/src/location/CLAUDE.md](packages/core/src/location/CLAUDE.md) |
| change the site-health verdict or add a detail-parse signal | [packages/core/src/health/CLAUDE.md](packages/core/src/health/CLAUDE.md) |
| add an endpoint, a response field or a live event; change startup or housekeeping | [packages/api/src/CLAUDE.md](packages/api/src/CLAUDE.md) |
| add a dashboard page, settings field, list column, filter or live update | [packages/dashboard/src/CLAUDE.md](packages/dashboard/src/CLAUDE.md) |
| change what the LinkedIn extension reads, covers or sends | [packages/extension/src/CLAUDE.md](packages/extension/src/CLAUDE.md) |
| add an end-to-end scenario or a Google wall mode | [tests/e2e/CLAUDE.md](tests/e2e/CLAUDE.md) |
| run the install tests in VMs | [tests/install/CLAUDE.md](tests/install/CLAUDE.md) |
| save and scrub an HTML fixture, add a bench case, the dev scripts | [scripts/CLAUDE.md](scripts/CLAUDE.md) |

## What this is

A job-board monitor. `pnpm fetcher` walks the boards in a headful Brave that SeleniumBase launches (driven over CDP), parses each posting with a site handler and submits the **facts** to the API. `pnpm start` runs the **API**: an express server with a classifier worker behind it that queues submissions, runs them through the gates, sends the digest and serves the dashboard. The browser extension sends the postings you open on LinkedIn to the same API, as the facts a handler would have parsed.

**The first rule of every gate: never drop a valid posting.** A few unrelated postings getting through is fine; a valid one lost is the failure that counts. When a gate, prompt or filter change trades recall for precision, keep recall: when unsure, keep the posting, and bench a change by the valid postings it loses before the noise it removes.

## Packages

```text
packages/core      @postingwatch/core: the classifier and its store. Config and the
                   settings registry, the SQLite layer, the URL record, job intake,
                   the queue worker, the gates, the digest, the model client and its
                   prompts, the notifier, the log sink and the typed events.
packages/fetcher   @postingwatch/fetcher: everything that touches a browser or a board:
                   the browser files, the sidecar client, stealth, anti-bot/, handlers/,
                   ats/, scraper.ts, client.ts, run.ts. Depends on core; core never
                   depends on it.
packages/browser-sidecar
                   sidecar.py: the only Python. A child of the run that launches each
                   browser through SeleniumBase CDP Mode and reports its debugging
                   endpoint; runs under `uv` (installed by `pnpm start`), deps in its
                   PEP 723 header. Not a pnpm workspace member.
packages/browser-container
                   the image the browsers run in, under Podman, when BROWSER_CONTAINER is on.
packages/api       @postingwatch/api: contract.ts (zod schemas, the one description of
                   the API), server.ts (routes, the dashboard bundle), live.ts (the
                   WebSocket streams), index.ts (starts the worker).
packages/dashboard @postingwatch/dashboard: React + Vite; reads everything through the API.
packages/extension @postingwatch/extension: Bedframe (Vite + crxjs) + Preact; reads the
                   posting open in LinkedIn and covers the cards the classifier would drop.
scripts/           dev tooling; imports the packages. llm-bench/ is its own workspace
                   package (@postingwatch/llm-bench) so the evalite deps stay out of the root.
tests/             root-level tests (the bundle, the scrubber, the install harness, these notes),
                   e2e/ (the whole pipeline against a fixture server) and install/ (VMs).
```

- Cross-package imports are `@postingwatch/core/<module>` and `@postingwatch/fetcher/<module>`: each package maps `./*` to `./src/*.ts`, and tsx and vitest read the sources. There is no build step between packages.
- The fetcher, the dashboard and the extension import only **types** from `@postingwatch/api/contract`. The fetcher and the extension write every description with `@postingwatch/core/html-markdown`, so both send the same markdown.
- The extension and the dashboard bundle some core modules into a browser page (the extension: `utils`, `drop-labels`, `linkedin-rules`, `location/excluded`, `location/place-resolve`, `html-markdown`; the dashboard: the catalogs and mode lists such as `job-site-catalog`, `tested-models`, `health/site-problems`). Such a module imports no config, log or Node module, since a runtime import would pull Node into the page. List them with `grep -rhoE "from '@postingwatch/core/[a-z/-]+'" packages/extension/src packages/dashboard/src | sort -u`.
- Inside a package, tests import `#src/<module>.js`.
- `settings.jsonc` and `data/` live at the repo root (`repoRoot` in `packages/core/src/config.ts`), never inside a package, so `pnpm --filter` changing the cwd changes nothing. `settings.jsonc` holds every setting and the dashboard edits it; an explicit `VAR=x` in the shell wins over it.

## The facts contract

`JobFacts` ([packages/core/src/types.ts](packages/core/src/types.ts)) is what a source submits: `url` (the listed link, the dedup key), `site`, `text` (visible page text, a line per block), `handler` (the handler that read the page; on a generic page the gates read `text`, not the JSON-LD description), plus whatever the handler parsed: title, company, posted, description (markdown), location, work types, skip reason, resolved URL, bot wall, apply-form questions.

**A source states facts; the classifier applies every policy.** The fetcher never decides that a work type mismatches or a location is excluded. It sends `workTypes: ['on-site']` and the API drops it, so the dashboard shows the drop and the extension gets the same treatment for free. `skipClassification: true` is the one exception, for status-only sites that vouch for their links.

## Pipeline

- **Fetch**: one `pnpm fetcher` run lists each site, claims the unseen links through `POST /api/links`, fetches details in parallel and submits `JobFacts`. The chain is in [packages/fetcher/src/CLAUDE.md](packages/fetcher/src/CLAUDE.md).
- **Classify**: the worker claims a pending job and runs the gate ladder in `classify.ts`, settling it as passed, dropped, geo or merged. The order, the remote/geo split and the model routing are in [packages/core/src/CLAUDE.md](packages/core/src/CLAUDE.md).
- **Notify**: submissions and verdicts restart a quiet window; when it elapses with the queue empty, everything passed-but-unnotified goes out as one message.

## Conventions

- **Package manager: `pnpm`**. Scripts are in [package.json](package.json). The root script is `pnpm fetcher`, never `fetch`: pnpm's built-in `pnpm fetch` shadows a script of that name silently.
- **TypeScript ESM**, NodeNext resolution. Local imports end in `.js` even when the source is `.ts`.
- **No `any`** (`@typescript-eslint/no-explicit-any: error`). **No unused vars** unless prefixed with `_`.
- **Comments are 1-2 lines and say why, never what.** eslint enforces the budget (`local/comment-budget`) and refuses a comment that opens with "see X" instead of a reason (`local/no-pointer-only-comment`). A reason that spans files or rests on a measurement goes in the module's CLAUDE.md, with a one-line why left beside the code.
- **No backwards-compat shim or feature flag for an internal refactor.** Change the code and its callers in one go.
- **Don't commit unless asked.**

## The CLI and the bundle

- [scripts/postingwatch.ts](scripts/postingwatch.ts) is the one entry: `pnpm start`, `pnpm shortcut` and every child the API starts (`fetcher`, `browser`) go through its command table. `pnpm build` bundles it with esbuild into `dist/postingwatch.mjs` ([scripts/build.ts](scripts/build.ts)).
- `pnpm start` runs the bundle: [scripts/run.mjs](scripts/run.mjs) rebuilds it when any file in `dist/postingwatch.inputs.json` is newer, then loads it, so an edit or a `git pull` never runs old code. The list is esbuild's metafile without `node_modules`, plus the lockfile and `build.ts`. `pnpm api`, `pnpm fetcher` and `pnpm shortcut` run the source under tsx.
- `run.mjs` is plain JS and imports [scripts/bundle-freshness.ts](scripts/bundle-freshness.ts) through Node's own type stripping, so tsx loads only for a rebuild; that module may import nothing but `node:` builtins. The bundle starts the API in about 450 ms against 760 ms under tsx (measured 2026-10-11).
- A child runs the bundle when the parent is the bundle, else the CLI source under tsx (`getCommandArgv` in core's `child-process.ts`); the bundle has no tsx beside it.
- No module the CLI imports may run on `isMainModule(import.meta.url)`: in the bundle every module has the bundle's URL, so each guard would fire. `start.ts` and `desktop-shortcut.ts` export `main` instead.
- A file read at run time is found from `repoRoot` (the folder holding `pnpm-workspace.yaml`, found by walking up), never from `import.meta.dirname`, which is `dist/` once bundled.
- `better-sqlite3` and `node-notifier` stay outside the bundle, because each loads a binary from beside its own module; they are root `dependencies` so `dist/` resolves them.
- `tests/build.test.ts` builds the bundle and runs `api` and `fetcher` from it, which is where a package esbuild cannot carry shows up (jsonc-parser's UMD `main` did).

## Tests

| Command | Runs |
| --- | --- |
| `pnpm test` | vitest, one root config over every package's `tests/` plus the root `tests/*.test.ts` |
| `pnpm test:e2e` | the whole pipeline: a scratch API per test, `pnpm fetcher` against the fixture server, a real browser on a scratch profile ([tests/e2e/CLAUDE.md](tests/e2e/CLAUDE.md)) |
| `pnpm test:install` | the installers inside VMs ([tests/install/CLAUDE.md](tests/install/CLAUDE.md)) |
| `pnpm test:sidecar` | the Python launcher's protocol with fake browsers; needs `uv`, no Chrome |
| `pnpm lint`, `pnpm typecheck` | eslint with the two local comment rules, then secretlint for credentials and private terms; tsc for the root, the dashboard and the extension |

Patterns to know:

- **Mock core modules by their package specifier** from fetcher and API tests: `vi.mock('@postingwatch/core/config', …)`. Vitest resolves the specifier to the same file the code under test imports. `config.dataDir` is required in a config mock, since `debug.ts` joins it.
- **Fetcher pipeline tests mock `#src/client.js`** (the API) and `#src/browser.js`; there is no storage to mock. `filterLinks` returns everything as unseen by default and `submitJob` records the facts; assert on those.
- **Fake `ExtractContext`** for handler-filter tests: spy `type`/`click`/`waitFor` and assert the call sequence ([euremotejobs.test.ts](packages/fetcher/tests/handlers/euremotejobs.test.ts) is the model).
- **HTML fixtures** for `parseListPageLinks` / `parseDetailPage` live in [packages/fetcher/tests/fixtures/](packages/fetcher/tests/fixtures/). They are saved pages: never run a formatter over them.
- **No fixture or bench case names a real person or company, or links a real posting.** A saved page carries the signed-in account, recruiters, every employer on it and the ids of real postings, and git history keeps whatever was committed. `pnpm fetch-fixtures` scrubs what it saves, `pnpm scrub-fixtures <file>` scrubs anything else, and `tests/scrub-fixtures.test.ts` fails on a fixture the scrubber would still change. It cannot see names written as plain prose; finding those is in [scripts/CLAUDE.md](scripts/CLAUDE.md).
- Store and classifier test patterns are in [packages/core/src/CLAUDE.md](packages/core/src/CLAUDE.md).

## What not to do

- Don't make `@postingwatch/core` import anything from `@postingwatch/fetcher`. The classifier must not know what a browser or a handler is; if it needs a fact, add it to `JobFacts`.
- Don't put policy in the fetcher. A handler parses; `classify.ts` decides. The extension sends the same facts and must get the same verdicts.
- Don't put URLs on record from the fetcher. `submitJob` owns the record, in one transaction; `filterLinks` only claims.
- Don't add an in-memory queue or cache in front of the database. `claimNextJob` is atomic and the file is small. The link claims in `jobs.ts` are the one exception: coordination for a single fetch, not a record.
- Don't attach generic browser-automation tools (such as a Chrome DevTools MCP) to inspect the scraper: they launch a blank Chrome instead of attaching to the scraper's browser. The CDP recipe is in [packages/fetcher/src/CLAUDE.md](packages/fetcher/src/CLAUDE.md).
