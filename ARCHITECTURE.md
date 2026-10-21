# PostingWatch architecture

> **Read this first** when picking up any PostingWatch task, especially after a
> conversation was compacted. It is the short map of the system as of
> 2026-09-19; [AGENTS.md](AGENTS.md) has the conventions and links the
> per-module CLAUDE.md files that hold the long form.
> **Keep it current**: when a package, table, endpoint or invariant changes,
> change it here in the same task.

## Shape

Five packages in a pnpm workspace (plus the Python sidecar, not a member), one direction of dependency:

```text
fetcher ──▶ core ◀── api        dashboard ──HTTP──▶ api ◀──HTTP── extension
   └──── types only ────▶ api/contract ◀──── types only ────┘
```

- `packages/core` (`@postingwatch/core`): the classifier and its store. No browser,
  no handlers. `config`, `db`, `urls`, `jobs`, `queue`, `classify`, `digest`,
  `health/` (the listing streak's read side, the detail-parse signals, the
  per-site report), `llm`, `notifier`, `debug`/`log-formats`.
- `packages/fetcher` (`@postingwatch/fetcher`): browser (CDP), site handlers, ATS
  readers, `scraper.ts` (list → fetch → parse → submit), `client.ts` (HTTP to
  the API), `site-health.ts` (write side), `run.ts`. Run by hand:
  `pnpm fetcher`. No cron.
- `packages/browser-container`: the Docker image `BROWSER_CONTAINER` runs the sidecar and its browsers in (`packages/fetcher/src/browser-container.ts` starts it).
- `packages/api` (`@postingwatch/api`): express. `contract.ts` (zod schemas, the one
  description of the API; types inferred from it), `server.ts` (routes, the
  dashboard bundle), `live.ts` (the two WebSocket streams), `fetch-run.ts` and
  `site-browser.ts` (the fetch run and the login browser, each a tsx child
  through core's `child-process.ts`), `startup.ts` (the store lock, the settings file, recovery, the
  ghost backfill, vacuum, in that order), `housekeeping.ts` (the daily
  scheduler), `events.ts` (worker outcome → `/api/events` frames), `index.ts`
  (the composition: start-up, the worker, housekeeping, the server, `shutdown`).
  `/api/health`, `/api/places` and the list window are core's `readHealth`,
  `placeVerdicts` and `sinceOfDays`; the routes only parse and answer. `pnpm start`.
- `packages/dashboard` (`@postingwatch/dashboard`): React + Vite; one paged list,
  patched live, and a page per job over it. Reads only the API. Own `tsconfig.json` (bundler resolution),
  excluded from the root one.
- `packages/extension` (`@postingwatch/extension`): the browser extension, Bedframe
  (Vite + crxjs) and Preact. A content script on linkedin.com reads the
  posting open in the right pane, the one `currentJobId` names, and the
  service worker posts it to `/api/jobs` as the same `JobFacts` a handler
  would parse, under the site name the fetcher gives LinkedIn
  (`www.linkedin.com`); a likely ghost gets a marker above its description,
  and the popup holds the API URL and the session's tally. In the search list,
  a card the classifier would drop for its work type, its place (on
  `EXCLUDED_LOCATIONS`, or hybrid or on-site outside `ALLOWED_LOCATIONS`) or
  its company is covered with the reason, LinkedIn's dismiss button kept above the cover, and fades once
  dismissed. A card whose posting the API took, new or known, gets a tick in its bottom-right corner, from the record of sent postings the service worker keeps 30 days in `chrome.storage.local`. A notice in the page's bottom-left corner warns when the URL names a posting the page has not shown after 5 s (nothing is sent), or when a posting reads without a field every posting shows: title, company, location, date, work type or description (it is still sent).
  The pane is found from its own `/jobs/view/<id>` link,
  so a pane still showing the previous posting is never sent under the new
  id. A posting's own page (`/jobs/view/<id>`, told apart from a search by its URL) links to itself from below the description too, so there the pane must also hold the header's meta line above the description; a search pane stops at its title link, because the list's cards above it carry meta lines of their own. Header fields are read only above the description, and `text` is the posting's own blocks: the header and the description, without button labels. Premium, "About the company" with the company's posts and more jobs are never sent, because the API fingerprints `text` to merge copies and runs its keyword check over it. Own `tsconfig.json` (bundler resolution), excluded from the root one.
  `pnpm extension` builds `dist/chrome`; load it unpacked in the browser you
  browse LinkedIn with, never the scraping browser: there it would submit
  every posting the fetcher opens.
- Repo root holds `settings.jsonc` and `data/` (`repoRoot` in core config). The job sites are `JOB_SITES` in `settings.jsonc`, a URL or a `//` comment per line (`job-site-lines.ts` reads them); the API writes a missing file from the defaults at start, the list from `default-job-sites.ts` among them. Cross-package imports are `@postingwatch/core/<module>`; the fetcher and the dashboard import only types from `@postingwatch/api/contract`, and the fetcher and the extension write every description with `@postingwatch/core/html-markdown`. The extension also bundles `@postingwatch/core/utils`, `@postingwatch/core/location/excluded` and `@postingwatch/core/location/place-resolve` (with the gazetteer they read, never the city list), so a card is covered by the rules that drop the posting: `isWorkTypeMismatch`, `locationExclusion`, `isBoundByPlace` with `locationVerdict`, `matchesBlacklistedCompany`. The city list stays in the API: the extension asks `POST /api/places` how it reads each card's place and goes by that answer over the gazetteer's. The dashboard bundles `@postingwatch/core/health/site-problems`, the names of the site-health problems. In-package tests use `#src/<module>.js`. No build step: `exports` map `./*` to `./src/*.ts`.

## Flow

1. `pnpm fetcher` → `GET /api/health` (fails fast when the API is down).
2. Per site: list links, an apply form or a Workable agent feed read as its posting
   (`handlers/apply-form.ts`), a link on `BLACKLISTED_URLS` or to a PDF, Word or image file skipped → `POST /api/links {urls}` → the API answers
   `{unseen}`: links neither on record nor claimed by this fetch, claimed now,
   in listing order → fetch the newest `MAX_DETAIL_FETCHES` (160) of them → the
   handler parses → `POST /api/jobs` with `JobFacts` → `{status: 'queued', id,
   ghost}` or `{status: 'known', id, ghost}` when the URL or its landing page
   was on record. `ghost` is the likely-ghost verdict, assessed at submit.
   Links over the cap are neither recorded nor retried:
   boards list newest first, so the next fetch takes the newest again.
   A page met during a temporary outage (`outage.ts`: a gateway status, or a navigation that failed on the network) is not submitted either, nor is a posting whose tab dropped before its page arrived, so its claim lapses with the fetch and the next one reads it.
3. The fetch ends: the fetcher records site health and sends the login walls
   and bot challenges it hit as its own message. `site-health.json` keeps each
   walled listing until a fetch gets past it, and the Site health dialog lists
   them. The API never hears about a fetch as a whole.
4. Worker (`CLASSIFY_WORKERS`, default 5): `claimNextJob` (one
   `UPDATE … RETURNING`) → `classifyJob` → `completeJob`, or `mergeJob` when
   the page fingerprints like a job on record. A gate needs the model and no
   key or model is set → the job goes back to pending and the loop waits 30 s. No answer for the job (a
   timed-out or factless merged call) → the job stays claimed and is tried again
   `LLM_RETRY_MS` (30 s) later, up to three tries, then `failed`. Two jobs in a row with no answer, or one refused outright (an
   unknown model, a rejected key, no credit) → the model is down
   (`model-health.ts`): those jobs go back to pending, the queue holds, the
   API stops the dashboard's fetch run and pushes `{type:'model'}`, and
   `/api/health` carries the outage. The next run to declare itself active
   clears it.
5. Digest: every settled job restarts a quiet window (`NOTIFY_DEBOUNCE_MS`,
   60 s). Window elapsed with an empty queue → the record is aged, then one
   `sendNotification` of all passed-and-unnotified jobs. `notified_at` is set
   only after delivery. `TELEGRAM_STREAM_ENTRIES` sends per job instead.
6. Dashboard: `GET /api/jobs?status=&q=&days=&before=&limit=50` for the first
   page and every filter change, keyset paged on the id; `days` is the window
   on `created_at` (omitted: `MAX_AGE_DAYS`, the default range; 0: all time).
   `GET /api/jobs/counts?q=&days=` gives the per-status counts the tabs are
   labelled with, under the same window and search, plus `ghost`: the likely
   ghosts among them, which `?ghost=1` lists whatever their status. The `/api/events` socket pushes
   `{type:'upsert', job}` on submit and on every verdict, `{type:'remove', id}`
   on a merge; the client patches its rows and refetches the counts. A
   `{type:'model'}` event refetches `/api/health`, and while it reports the
   model down the shell shows an alert with a link to the AI model setting. Read
   state is a set of ids in the browser's localStorage, and so are the
   site-health problems marked read; the server never sees either. A title
   opens the job's page, `GET /api/jobs/:id`: the row plus its
   `facts`, the text body the list leaves out.
7. Extension: `POST /api/jobs` with the `JobFacts` read off the posting
   open in LinkedIn's right pane, once per selection; from there it is
   step 4. The answer's `ghost` verdict marks the posting in the pane, and the list ticks the card of every posting the API took.
   A posting the API never got stays with the service worker, which sends it again after the next posting the API takes, or at the minute poll: the page sends only the posting it shows.
   Nothing is harvested off the list: reading a posting needs a
   logged-in page, and the scraping browser is not one. The service worker
   reads `workTypes`, `excludedLocations`, `allowedLocations` and
   `blacklistedCompanies` from `GET /api/settings` when it starts and every
   minute into `chrome.storage.local`, and the content script covers the list's
   cards those settings would drop; a failed read keeps the last ones. The
   model's country fallback does not run there, so a place the gazetteer
   cannot resolve ("Greater Karachi Area") stays uncovered.

## The contract: facts in, policy in core

`JobFacts` (`packages/core/src/types.ts`, mirrored by the `jobFacts` schema in
`packages/api/src/contract.ts`): `url` (the listed link, the dedup key), `site`,
`text`, plus what the handler parsed — `title`, `company`, `posted`,
`description`, `location`, `workTypes`, `workTypeSkipUnknown`, `skipReason`,
`resolvedUrl`, `botWall`, `networkIdleTimedOut`; `skipClassification` for
status-only sites that vouch for their links; `applyQuestions`, the vendor's
apply-form questions, which the fetcher adds for Greenhouse, Ashby, Recruitee,
Lever, Workable and Jobvite postings whatever board listed them, and the model reads ahead of the posting.

`description` is markdown, written by `@postingwatch/core/html-markdown` (turndown; a link
keeps its text, an image goes) for both sources, and `text` keeps a line per
block, so the dashboard can show a posting as it was laid out. Every gate reads
them as stored except simhash, which fingerprints the description's plain text
(`markdownToText` in core): a numbered list's numbers are words to its tokenizer.

Sources never decide. `classify.ts` applies, in this order: bot-blocked, empty page, keywords (`MIN_KEYWORDS` distinct), work type, location (+ LLM country fallback), handler skip reason, blacklist, simhash (a hit on a copy that got past the free checks is a merge, or a drop when the match is an imported URL with no job; the fingerprint is taken and stored before the first check, and a copy stating no work type or place is screened with its copies'), stop-word, language, language requirement, isJob, age, isRemote, relevance, eligibility, salary, geo hold-back (status `geo`, withheld not dropped).

The likely-ghost verdict (`ghost.ts`) is not a gate. It is read off cheap
signals at submit and stored on the row, and one signal comes later: the
fetcher looks at notified LinkedIn postings again (`/api/rechecks`) and a
closure within three days of posting joins the verdict, as does the extension
reading a closed posting on record. `GHOST_AS_DROPPED` reads a passed or geo
ghost as dropped at query time, and nothing stored changes.

## Store: `data/postingwatch.db` (better-sqlite3, WAL, `user_version` 8)

- `jobs(id, status, reason, site, url, title, company, posted, locations JSON,
  facts JSON, created_at, classified_at, notified_at, ghost, ghost_signals
  JSON, rechecked_at)`: one row per posting. `ghost` is `ghost | clear |
  unknown`, null only until the start-up backfill reaches it; v5 nulls every
  verdict, since its signals differ. `rechecked_at` dates the last second look.
  Status `pending → processing → passed | dropped | geo | failed`. `facts` is
  the submission as received and is never cleared: the text body lives there.
  `url` is the landing page when the fetch was redirected, else the listed link.
- `urls(url PK, simhash, last_seen_at, job_id → jobs ON DELETE CASCADE)`:
  every address ever listed, keyed by `canonicalUrl` (query dropped except
  `jk` / `jobId`). One job has many: the listed link, the landing page, every
  copy that fingerprinted the same. The simhash is per URL because copies of
  one job differ slightly. `job_id` is null only for rows carried over from
  the run-based layout.
- `ats_boards(provider + token PK, last_polled_at, misses, etag)`: the employer
  boards the ATS sweep reads and how each last read went. The fetcher
  registers what it discovers (`POST /api/ats/boards`, known boards left as
  they are), reads the list (`GET`) and records its polls (`PUT`). A table of
  its own, not derived from `urls`, because that record is pruned and a board
  found once must outlive its postings.
- Known ⇔ a row in `urls`, by canonical URL. No id is guessed from the path
  (`jobIdKey` is a display id for logs and the digest): another spelling of a
  known posting costs one detail fetch, then simhash merges it. Re-listing
  bumps `last_seen_at`.
- Housekeeping (`packages/api/src/startup.ts`, `housekeeping.ts`): `vacuumDb` once at start, before
  the worker and the server (`VACUUM`, then the WAL truncated to zero; a
  failure is logged, not fatal). Then at start and every 24 h:
  `pruneUrls` (URLs past `SEEN_TTL_DAYS`, then jobs left with no URL),
  `reclaimFreePages` (`PRAGMA incremental_vacuum`; the file is opened with
  `auto_vacuum = INCREMENTAL`, a file without it is rebuilt once), then
  `backupIfDue` when the newest archive is a day old.
- Backups (`packages/core/src/backup.ts`, after x-profile-location): `VACUUM
  INTO` a read-only connection → integrity_check and row counts on the copy →
  gzip → integrity_check on the live file → keep the newest 5 in
  `data/backups/postingwatch-<UTC stamp>.db.gz`. `restoreDb` unpacks and verifies
  first, then swaps, keeping the old file and its WAL as `*.replaced-<stamp>`.
  CLIs: `pnpm backup [--keep N]`, `pnpm restore <archive>` (refuses while the
  API answers).
- Migration (`user_version` 8): a version-0 file (the run-based layout) has
  its `seen` table copied into `urls`; `runs`, the per-run `jobs` and
  `match_hooks` are dropped. A version-1 file loses `urls.job_key`, the guessed
  id. A version-2 file gains `ats_boards`, filled once from the
  `ats-boards.json` beside it. A version-3 file gains the ghost columns, and its
  `site = 'extension'` rows become `www.linkedin.com` (`facts` keeps what was
  sent). A version-4 file gains `rechecked_at`, a version-5 file a sibling's
  listings as data. A version-6 file has each job's own fingerprint taken again
  from its description, and every other fingerprint dropped. A version-7 file
  has `work_type` become `work_types`, every arrangement a posting offers.
  Only the one store in use is carried forward: a file older than the previous
  version is refused (`db.ts`).

## Invariants (do not break)

- core never imports fetcher. A new fact goes into `JobFacts` and the zod
  schema, a new rule into `classify.ts`, never into a handler.
- `packages/core/src/utils.ts` has type imports only, and
  `packages/core/src/health/site-problems.ts` and `job-site-lines.ts` none: the
  extension bundles the first and the dashboard the other two, and a runtime
  import of `config` would pull Node modules into the page. The extension also bundles
  `location/excluded.ts` and `location/country-resolve.ts`, so neither imports
  config, the log or Node; the settings autocomplete's city list lives in
  `location/gazetteer-names.ts`, since `city-timezones` would add 1.9 MB to
  every LinkedIn page.
- Link claims are in memory (`jobs.ts`), keyed by canonical URL, per database:
  coordination for one fetch, not a record. `submitJob` releases one; the fetch
  reporting finished releases the rest, so a link over its cap or whose page
  failed is the next fetch's. Only a fetch that dies unreported leaves them the
  6 h. The fetcher never marks anything known; `submitJob` does, for the listed
  and the landed URL, in one transaction.
- `findSimhashMatches` skips the job's own URLs, so a requeued job never
  matches itself. `rememberSimhash` stores only a parsed description (200+
  chars), fingerprinted from its plain text, on the URL row, whatever the
  verdict. A copy merges only into one no free check dropped. No fingerprint
  cache: the scan is a query. Each distinct word gets one vote, so the words
  every posting uses cannot outvote a posting's own (core notes).
- A merge moves URLs first, then deletes the job; the dashboard gets `remove`
  then the surviving job's `upsert`.
- Crash safety: `recoverProcessing` requeues `processing` rows at API start;
  the digest marks only after delivery and retries in five minutes on failure.
- A drop reason is `fmt.<drop>.reason(args)` from `log-formats.ts`; the same
  string is logged and stored. Never a bare string.
- The ghost verdict never gates. `GHOST_AS_DROPPED` is one SQL expression
  (`shownStatusSql`) that the list, the counts, the digest and the Telegram
  stream all read through; the stored status never changes.
- Every request body and query is parsed with the contract's zod schema before
  a handler sees it; a 400 names each issue.
- `settings.jsonc` is the one config file. The API reads it at start, again
  before a fetch run and before `GET /api/settings`, never over a key set in
  the shell: a hand edit counts without a restart, and a test or a scratch run
  keeps the model and the notifier out of the loop through its environment.
- Logs (`data/api-*.log`, `data/fetch-*.log`) are debug only. The dashboard
  reads the database through the API.
- The API binds to `127.0.0.1` unless the settings put `API_HOST` at `0.0.0.0` for the
  phone (port 1356, see the API notes); no auth, so ufw decides who reaches it;
  CORS only for extension origins.
- The root script is `pnpm fetcher` (`pnpm fetch` is a pnpm built-in).
- HTML fixtures in `packages/fetcher/tests/fixtures/` are saved pages. Never
  run a formatter over them.

## Commands

`pnpm start` (setup, then the API + worker serving the dashboard on 127.0.0.1:1356) ·
`pnpm dashboard` (rebuild the bundle the API serves) · `pnpm extension`
(build the extension into `packages/extension/dist/chrome`) · `pnpm api` (the
API without the setup) · `pnpm fetcher` · `pnpm backup [--keep N]` · `pnpm restore
<archive>` · `pnpm handler-quality [--days N] [--site <name>]` (detail-parse
signals per site, read off the stored facts; the bands are in
`packages/core/src/CLAUDE.md`) · `pnpm test` · `pnpm build` (tsc, the dashboard, then `dist/postingwatch.mjs`) · `pnpm lint`
· `pnpm test:e2e` (each file starts its own browser on a scratch profile, seven files at a time). HMR: `pnpm --filter @postingwatch/dashboard dev` beside
`pnpm api`.

## Status (2026-09-19, evening)

- Store redesigned to `jobs` + `urls`, runs and CV hooks removed, zod contract
  added, dashboard rewritten as one live list. Uncommitted, like the split.
- Verified: unit tests green, tsc (root + dashboard) and eslint clean; the
  dashboard bundle builds; the API smoke-tested over HTTP on a scratch
  `DATA_DIR` with every LLM gate off (links, submit, repost merged by simhash,
  list, filters, 400s, SSE); the migration run against a backup of the live
  `data/postingwatch.db` (5468 URLs carried over).
- `reloadConfig` is gone: the health route briefly reloaded the config file
  with override on, which put the real model route and Telegram back into a
  gates-off smoke run. A reload never overrides a key set in the shell.
- Added afterwards: incremental auto-vacuum, the daily housekeeping pass and
  the backup/restore scripts, both run against a copy of the live store.
- Not run yet: `pnpm test:e2e` (rewritten around `/api/jobs`, no browser was
  up), a real LLM route through the worker, the dashboard in a browser.
- The live API process still runs the run-based code; the migration happens
  on its next start.
- 2026-09-20: the browser extension is built (`packages/extension`): it
  sends the posting open in LinkedIn's right pane as `JobFacts`. A first
  version sent the list's links into an `inbox` table that a pseudo-site
  drained; a live fetch read 20 of its 50 links without an auth wall, at
  30 s a page, and meanwhile the extension harvested 2103 links off the
  fetcher's own LinkedIn tabs. Both the table and the harvest were removed
  the same day: postings are read where a person is logged in, one at a
  time, and the API keeps its two tables.
- 2026-09-23: likely-ghost detection (`packages/core/src/ghost.ts`): a verdict
  per job, a Ghost tab and chip in the dashboard, `GHOST_AS_DROPPED`, and a
  marker in the extension, which now reports `www.linkedin.com` as its site.
  Verified with unit tests and an API smoke run on a copy of the live store
  (2,972 rows: 181 ghost, 2,661 clear, 130 unknown).
- 2026-09-23, later: arc.dev waits for its posting column and fetches one posting
  at a time (its API answers parallel tabs with 429), Indeed reads JSON-LD
  first, a list page never adopts an open tab, the sidecar bounds a captcha solve
  at 45 s, and the Google sweep gives a solver click 15 s. The e2e suite shares
  `tests/e2e/harness.ts` (no live config file, a browser per file on a scratch
  profile) and adds board scenarios and pitfall scenarios; see
  [tests/e2e/CLAUDE.md](tests/e2e/CLAUDE.md).
- 2026-09-25: a page per job in the dashboard (`/jobs/:id`, over the list; the
  whole row links to it), and postings keep their layout: `description` became
  markdown and `text` a line per block. Rows stored before keep flat text. New
  fingerprints differ a little from old ones, so a repost of a job seen before
  may not merge and notifies again; Alex accepted that for the transition.
- 2026-09-27: fingerprints give each distinct word one md5 vote and merge within
  16 bits, where every occurrence voted through FNV-1a lanes and merged within
  10. On a copy of the store, merges of unrelated postings went from 390 to 0,
  and near-identical copies merged went from 428 to 427. v7 takes the stored
  fingerprints again; details and the measurement are in the core notes.
- Open: the notification model is "per batch with a
  debounce, improve later".
- 2026-10-09: every setting is one entry in `packages/core/src/settings-registry.ts`
  (file key, default, note, parse rule); `config.ts` builds its object from it and
  `settings.ts` seeds the file and renders the view from it. The API's zod
  schemas assert `SameShape` against the core types they mirror (`JobFacts`,
  `AtsBoard`, `GhostAssessment`, `ModelOutage`), so a field added on one side
  fails `tsc`. LinkedIn's text rules (badge, skip reason, dates, description
  selectors) are `core/linkedin-rules.ts`, read by the handler and the extension
  alike. The fetcher's `browser.ts` is a barrel over `cdp-endpoint`,
  `window-placement`, `tab`, `page-wait`, `list-page`, `detail-pool`,
  `page-verdict` and `pool`.
