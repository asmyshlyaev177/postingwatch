# API

Express, one process, with the classifier worker started beside it
([index.ts](./index.ts), the composition and `shutdown`; [startup.ts](./startup.ts) runs the store lock, the settings file, recovery, the ghost backfill and vacuum in that order; [housekeeping.ts](./housekeeping.ts) is the daily scheduler, whose timer `shutdown` clears; [events.ts](./events.ts) turns a worker outcome into the `/api/events` frames, `settledEvents` unit-tested in `events.test.ts`). It binds to `127.0.0.1` unless the settings move `API_HOST`
(the phone's way in, below), and has no auth. CORS is
answered only for `chrome-extension://` / `moz-extension://` origins, and bodies
are JSON, so a page on any other site cannot queue jobs or spend LLM calls.

Every body and query is parsed with the zod schema in
[contract.ts](./contract.ts) before a handler runs; a 400 names each issue. The
same file's inferred types are what the fetcher's `client.ts`, the dashboard's
`api.ts` and the extension speak — the API is described once and the types come
off it.

The API depends on `@postingwatch/fetcher` for one module pair: the browser container's lifecycle lives with the browser code in the fetcher ([browser-container.ts](../../fetcher/src/browser-container.ts), [browser-container-deps.ts](../../fetcher/src/browser-container-deps.ts)), and the API runs its check and build ([container-build.ts](./container-build.ts)) because a settings save is where the setting changes.

`@postingwatch/core/html-markdown` is the one writer of `JobFacts.description`,
which the fetcher and the extension import so both send the same markdown. It
sat in this package until 2026-10-09 with no reason recorded; its inverse,
`markdownToText`, was in core all along.

It marks emphasis a line at a time, with the whitespace and breaks at its edges
outside the markers. LinkedIn puts a heading and the `<br>`s after it in one
`<strong>`, and a marker against a break or a blank line reaches the job page as
literal asterisks: on 2026-09-25 that was 13 of the 14 broken descriptions stored
that day. Re-parsed from their public pages through the fetcher's parser, none of
the day's 20 LinkedIn postings showed a marker. Rows stored before the fix keep
theirs; nothing rewrites a stored description.

It drops every `<button>`. LinkedIn clamps the whole posting with CSS behind a
"… more" button inside the description, and its text ended all 548 LinkedIn
descriptions the extension had stored by 2026-09-25, so a whole posting read as
a cut one. Every button in the fetcher's saved fixture pages is page UI (Apply,
Save, Show more), so none carries posting text.

`settings.jsonc` holds every setting (see [core](../../core/src/CLAUDE.md)), and
`PATCH /api/settings` applies a save to the running process. The file is read
again before a fetch run starts and before `GET /api/settings` answers, so a
hand edit to it counts without a restart; a key set in the shell stays as it is,
which is how a test or a scratch run keeps the model and the notifier out of the
loop.

## Routes

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/api/health` | fetcher, `pnpm start`, `pnpm restore`, dashboard | `{ok, degraded, threshold, maxAgeDays, modelOutage, needsSetup}`. The fetcher's reachability check; the dashboard labels its default range with `maxAgeDays`. `modelOutage` is `{since, jobs, lastError}` while the model is down, else null. `needsSetup` is true while the model is in use (`llmInUse`) and no key is stored: the dashboard opens its setup wizard on it. The whole body is core's `readHealth()` (`health/api-health.ts`), so `pnpm start` and the dashboard read a shape core owns. |
| POST | `/api/links` | fetcher | `{urls}` → `{unseen}`: neither on record nor claimed by a running fetch. Claims them, in memory, until the fetch reports finished (6 h at most). |
| POST | `/api/jobs` | fetcher, extension | `JobFacts` → `{status: 'queued', id, ghost}` (202), or `{status: 'known', id, ghost}` when the URL or its landing page is on record. `ghost` is the stored likely-ghost verdict `{verdict, signals}`, null for a known URL with no job; the extension marks the posting with it. A known URL sent with `skipReason: 'closed'` (the extension reading a closed posting) is recorded as a second look. |
| POST | `/api/fetch/state` | fetcher | `{active, walls, startedAt}` (204). A run declared active holds the digest and clears a model outage that began before `startedAt`, its launch, which resumes the queue; ending one releases the digest, hands over the sites that were blocked, and frees the links it claimed but never submitted. |
| GET, POST, DELETE | `/api/fetch/run` | dashboard | The run control. GET `?runId=&since=` reads `{runId, outcome, startedAt, endedAt, exitCode, from, lines}`; POST starts a fetch run (202) or 409 if one is in flight; DELETE stops it (202) or 409 if none is. All three answer the same shape. However the run ends, the API reports it ended as `/api/fetch/state` would: a stopped run is killed before it can say so itself. |
| GET, PUT | `/api/fetch/schedule` | dashboard | `{everyMinutes, enabled, nextRunAt}`: the runs the API starts itself ([fetch-schedule.ts](./fetch-schedule.ts)); `nextRunAt` is the pending tick, null while paused. PUT `{everyMinutes, enabled}` writes `FETCH_EVERY_MINUTES` and `FETCH_SCHEDULE_ENABLED` to the settings file and re-arms; an interval that is not a whole number from 15 to 1440 is a 400, and the file is left alone. JSON body only, like the run control: it starts paid runs. |
| GET | `/api/fetch/log` | dashboard | WebSocket: the run's output, one `FetchRunState` frame per batch. Opens with the backlog from `?runId=&since=`; a bad cursor is refused with 400. |
| GET | `/api/jobs` | dashboard | `?status=&ghost=1&q=&days=&before=&limit=` → `{items, next}`, newest first, keyset paged on the id. `days` windows `created_at`: omitted = `MAX_AGE_DAYS`, 0 = all time (`sinceOfDays` in core's `jobs.ts`, which the counts and site-health routes share). `ghost=1` keeps likely ghosts only; any other value is a 400, since `z.coerce.boolean` would read `false` as true. `status` is the status a job reads as, which `GHOST_AS_DROPPED` changes for a ghost. |
| GET | `/api/jobs/:id` | dashboard | One job for its page: the row `/api/jobs` lists, plus `facts`, the submission as received (description and page text included), which the list leaves out for size. 404 once it merged into another job or was pruned, 400 for an id that is not a positive integer. Registered after `/api/jobs/counts`, which it would otherwise read as an id. |
| POST | `/api/jobs/:id/ghost-check` | dashboard | `{}` → `GhostAssessment`: the job page's Ask the model button. One call to the stored model (`checkGhostByModel` in core) asks whether the posting is a ghost; the answer is kept on the row as a `model` signal with `says` and the reason, a ghost answer weighs 2 and a real one 0, and the row is pushed to the dashboards. 404 for no such job, 502 with the model's failure. JSON body only: it spends money. |
| GET | `/api/jobs/counts` | dashboard | `?q=&days=` → `{pending, processing, passed, dropped, geo, failed, ghost}`: what each tab holds, under the list's window and search. `ghost` is not a status: those jobs are counted under their statuses too, so a total sums the six statuses only. |
| GET | `/api/site-health` | dashboard | `?days=` → one `SiteReport` per site the window or `site-health.json` knows, problems first: page-kind counts, the listing streak and any wall, `problems` (core's thresholds, [health](../../core/src/health/CLAUDE.md)), `shares` (the share each parse problem was read on), and the first five postings behind each count. `days` as `/api/jobs`. |
| GET | `/api/handler-health` | dashboard | `HandlerDrift[]`: the handlers whose required or optional fields stopped parsing, from the streak file the fetcher writes ([health](../../core/src/health/CLAUDE.md)). |
| GET | `/api/monitors` | dashboard | `{monitors, note}`: what `SEARCH_MONITOR` can name, read from xrandr; `note` says why the list is empty or why the setting does nothing here. |
| GET | `/api/urls` | fetcher | Every URL on record, plus the list pages `/api/links` still skips; the ATS registry mines board tokens from it, and the Google sweep stops paging a query that brings only these. |
| POST | `/api/list-pages` | fetcher | `{urls}` (204): dates a read of each page the scraper read as a listing, in one transaction; `/api/links` reports it seen until `LIST_PAGE_RECHECK_DAYS` after that read. |
| GET | `/api/rechecks` | fetcher | `?site=` → `[{id, url}]`: the site's passed and geo jobs due a second look for a closure, 2 h to 3 days after posting, once a day, until one is found closed. |
| POST | `/api/jobs/:id/recheck` | fetcher | `{closed}` (204; 404 for no such job). Dates the look; a closure within 3 days of posting joins the ghost verdict, and the row is pushed to the dashboards. |
| GET, POST, PUT | `/api/ats/boards` | fetcher | The ATS board registry. GET lists every board with its last read; POST `{boards: [{provider, token}]}` registers new ones → `{added}`, known ones left as they are; PUT `{boards: [AtsBoard]}` records how a sweep's reads went (204). |
| GET | `/api/events` | dashboard | WebSocket: `{type:'upsert', job}` on submit and every verdict, `{type:'remove', id}` on a merge, `{type:'model'}` when the model goes down or a run clears it. |
| POST | `/api/places` | extension | `{places, allowedLocations, excludedLocations}` → `{verdicts: [{place, allowed, excluded}]}`: how the city list reads each card's place against the lists sent, which are the ones the extension's covers go by. `allowed` is `locationVerdict` (`allowed`, `not-allowed`, `uncertain`), `excluded` is `locationExclusion`, paired per place by core's `placeVerdicts` (`location/place-verdicts.ts`, the one module that reads the city list for this); the extension applies the work-type rule itself. No side effects. |
| GET | `/api/options` | dashboard | `{languages, locations, companies}`: what the settings form suggests. Languages are what the detectors can name, locations are the places on record ahead of the gazetteer, companies are every one seen. ~96 KB, so the form caches it for the session. |
| POST | `/api/settings/test-model` | dashboard | `{model, apiKey?}` → `{ok, ms, error?}`: the Settings button. One request shaped like the classifier's, JSON mode, capped at 16 tokens, with the key typed in the form or else the stored one; nothing is saved and the classifier's route and failure count are left alone. JSON body only, like `POST /api/fetch/run`: it spends money. |
| POST | `/api/settings/draft` | dashboard | `{brief}` → `SearchDraft`: the setup wizard's second step. One call to the stored model (`draftSearchSettings` in core) turns a description of the search into keywords, stop words, areas, work types, locations, languages, a salary floor and a `siteScope` for the board catalog; nothing is saved, and the call counts toward no outage. 502 carries the model's failure, a timeout or an answer that was not settings. JSON body only, like the connection test: it spends money. |
| POST | `/api/browser` | dashboard | `{site}` → `{url}` (202): opens the board's front page in the scraping browser, for a login by hand behind an auth or bot wall. `site` is the hostname site health names, resolved to a front page by core's `siteFrontPage(site, jobSites)` in `job-site-lines.ts` after the settings file is read again; a site the job sites do not list is a 404, so a cross-site page cannot open a page of its own in a profile that holds every board login. The child is the CLI's `browser` command (`scripts/start-browser.ts`), spawned as a fetch run is ([site-browser.ts](./site-browser.ts)); it ends itself when the browser is closed, a second press attaches to the open browser through `.postingwatch-cdp`, and `shutdown` kills what is still open. JSON body only, like the run control. |
| GET | `/api/browser-container` | dashboard | `BrowserContainerStatus`: `{mode, state, checks, agentPrompt, log, startedAt, endedAt, error}`. `state` runs `checking` → `missing` (a check stops it; `agentPrompt` covers every missing check) or `building` → `ready`/`failed`; `log` is the build's last 200 lines. A mode no run has covered yet, e.g. set by hand in `settings.jsonc`, starts a check and build in the background, answered `checking`. In memory: one API process ([container-build.ts](./container-build.ts)). |
| POST | `/api/browser-container/build` | dashboard | `{}` → `BrowserContainerStatus` (202): checks the machine again and, when nothing is missing, builds a stale image. One run at a time: a second press joins the run in flight. 400 while the setting is off. JSON body only, like the run control: a first build downloads ~5 GB. |
| GET, PATCH | `/api/settings` | dashboard, extension | The editable settings. GET reads `settings.jsonc` again first, then blanks the three secrets and reports `secretsSet` instead. PATCH writes only the keys it carries, so what it leaves out keeps its stored value — which is how a form that never receives a secret cannot clear one. A PATCH that turns `BROWSER_CONTAINER` on, or changes its GPU, starts the browser container's check and build without waiting for it. 400 names a bad value; 500 means the file, not the request. The extension reads `workTypes`, `excludedLocations`, `allowedLocations` and `blacklistedCompanies` off GET every minute to cover the LinkedIn cards they would drop. |

The API test starts `createApp()` on a random port with a real worker and a
mocked `classifyJob`, and talks HTTP. Mock core modules by package specifier
(`vi.mock('@postingwatch/core/config', …)`); vitest resolves it to the same file the
code under test imports.

## The run control

[fetch-run.ts](./fetch-run.ts) runs the fetcher's entry under tsx in the
API's own node, from `packages/fetcher`, with `UV_THREADPOOL_SIZE` from the
rule `pnpm fetcher` reads too (`getThreadPoolSize` in core). Until 2026-09-29 it
spawned `pnpm fetcher`: on Windows pnpm can be a `.cmd`, which `spawn()` runs
only through a shell, and each process pnpm added was one more for a stop to
reach. The API is the long-lived process, so it owns the child; the run reports
itself the ordinary way, through `/api/fetch/state` and the postings it submits. The spawn, the line capture and the tree kill are `spawnTsxChild` in core's `child-process.ts`, which [site-browser.ts](./site-browser.ts) and the e2e harness's API use too, so the lifecycle is written once.
`fetch-run.test.ts` mocks `node:child_process` — a real run drives a browser,
spends LLM credit and messages Telegram. `fetch-run-stop.test.ts` stops a real
run of a fake fetcher that has a child of its own.

Six things about it are load-bearing, and four were found by running it:

- **A stop ends the run's whole process tree** (`killProcessTree` in core). On
  POSIX the run leads its own process group and the stop signals `-pid`; the
  sidecar leads another, so the fetcher passes the signal on to it
  (`forwardExitSignals`) before dying of it. Windows has no groups, so
  `taskkill /T /F` follows parent pids. Measured 2026-09-22, with pnpm in
  front: one run was four processes, and SIGTERM to the leader alone stranded
  three, and the sidecar's browsers under them. On Windows the run is not
  detached: a detached child has no console, and each console program under it
  (uv, Python) then opens a window of its own.
- **A second Stop is the same stop.** A press while the first is still ending
  found the tree half gone, failed, and turned the stop into a failed run.
- **A stop is not a failure.** A stopped run dies of SIGTERM on POSIX and exits
  1 under taskkill on Windows (pnpm also trapped SIGTERM and exited 1), so
  `stopping` is what tells a requested stop from a failure, and it settles the
  run's `outcome`.
- **The content-type guard reads the header, not `req.is()`.** `req.is()` is
  false when a request carries no body, and the dashboard has none to send — so
  it answered 415 to the only caller it was meant to let through. The guard
  matters because a cross-site page can POST here without a preflight, but
  cannot set `application/json` without one.
- **A run is killed in the API's `shutdown`** ([index.ts](./index.ts)), which
  ends its tree at once and records it as stopped. Left alone, a run outlives
  the API on POSIX, in a group of its own. On Windows, Node puts each child it
  spawns in a job object that ends with it, so the fetcher goes with the API;
  the Python under uv, which uses none, is left to notice its stdin closing.
- **`/api/fetch/log` is its own stream, not a `/api/events` variant.** That one
  broadcasts the same job event to every dashboard; a log reader needs its own
  cursor, so a mid-run join is caught up and a reconnect resumes rather than
  replaying.

**A run starts from the settings file as it stands.** The child takes its
settings from the API's environment and counts them as set in the shell, over
the file it reads itself, so `startFetchRun` reloads `settings.jsonc` into that
environment first (`reloadSettings` in core). Without it a run walked the job
sites the API started with, whatever had been edited by hand since.

**A run is a record, and it owns its output.** `Run` holds the id, the timings,
the outcome and the lines; starting one replaces the record rather than clearing
a shared buffer, so a log line belongs to a run instead of to whatever the buffer
last held. Only the current-or-last run is kept — the dashboard shows one, and
the fetcher writes its own NDJSON to `data/fetch-<runId>.ndjson` regardless.
Keeping the previous few would be one field here, and nothing asks for it.

Two consequences, and both are why `runId` is on the wire:

- **Lines are numbered within their run**, so `from` restarts at 0 each time. A
  cursor carried across a boundary would otherwise skip the new run's opening
  lines — the ones that say it started. `readFetchRun` reads a `since` whose
  `runId` is not the current run as 0, which makes a stale cursor harmless
  rather than silently wrong. Run ids start from the clock, not 1: a tab keeps
  its cursor across an API restart, and the new process's run 1 matched one
  from the old process (found in review, 2026-10-02).
- **`outcome` is settled here, not inferred from the exit code.** `running`,
  `finished`, `stopped`, `failed`. `exitCode` stays whatever the process
  reported — pnpm exits 1 on a SIGTERM it trapped, so a stop and a failure
  share a code and only the outcome separates them. The log line carries both
  (`[run] stopped (exit 1)`), so nothing is hidden.

## The schedule

[fetch-schedule.ts](./fetch-schedule.ts) starts a fetch run every `FETCH_EVERY_MINUTES` while `FETCH_SCHEDULE_ENABLED` is on; the dashboard's duration field and play/pause button beside Log set both through `PUT /api/fetch/schedule`.

- The API owns the timer, because it is the long-lived process and already owns the run. A tick starts a run through the same function as the Run button (`app.startFetchRun`), so a scheduled run reports its end the same way, and its log opens with a `[schedule] started` line.
- An interval, not a cron: a cron was unfriendly to set by hand. It is a `setTimeout` chain counted from arming; each tick sets the next before it starts a run.
- A tick while a run is in flight is skipped and logged (`[schedule] skipped: a run is in flight`), never queued: a queued run would fetch the same boards again straight after the first.
- The floor is 15 min because runs take about that long: 50 finished dashboard runs from 2026-10-15 to 2026-10-20 took 12.3 min on average (median 10.5, 7 to 25), and ~15.6 min on average since 2026-10-19. Re-check with `grep -h "fetch run" data/api-*.log`. The ceiling is a day; core's `toFetchEveryMinutes` also holds a hand-typed value to it, since a timer past 2^31 ms fires at once.
- It is armed at start and re-armed after every `PATCH /api/settings` and `PUT /api/fetch/schedule`, and re-arming restarts the count from now. A hand edit to `settings.jsonc` applies at the next save from the dashboard or the next start, not at the next run's reload.
- A `FETCH_SCHEDULE` key left in a settings file by the cron build is read by no setting and ignored (`settings.test.ts`).

## The live updates are WebSockets

`/api/events` and `/api/fetch/log` are sockets ([live.ts](./live.ts)), SSE until 2026-10-02: two streams a dashboard tab used up the six HTTP/1.1 connections a browser keeps per origin for all its tabs, and a third tab could not load. The measurement is in [the dashboard's notes](../../dashboard/src/CLAUDE.md).

- **Upgrades reach the `http.Server`, not the express app**, so `index.ts` and the API tests start one with `app.createServer()`; `app.listen` would open no socket. It passes only WebSocket handshakes on (`shouldUpgradeCallback`): with an upgrade listener, Node sends every request naming an `Upgrade` there, and an h2c request got 404 instead of its answer.
- **Only the page's own origin may open one.** CORS does not cover sockets, so without the check any site could read the job events and the run log. `Origin` must name the `Host` the request came to; a client that sends no `Origin` is a script, which no browser rule stops anyway.
- **A refusal is a bare status line**: 403 for another origin, 404 for a path that streams nothing, 400 for a bad log cursor or a target that is not a URL. Nothing in the handler may throw: it runs outside express, so a throw ends the API. `GET http://a:b/api/events` with an `Upgrade` header did that until the review of 2026-10-02.
- **Node drops its own listeners from a socket it hands over**, so `refuse` adds an error listener, and so does every opened socket: an error on either would otherwise end the API.
- **Nothing is read from a socket**, so `maxPayload` is 1 KiB and a client that sends more is cut off.
- **A proxy in front must pass upgrades.** The Vite dev server and the e2e harness proxy `/api` with `ws: true`. portless 0.15.5 passes them with `Host` and `Origin` as the browser sent them, so the origin check holds behind it (read in its source, 2026-10-02).

## Serving the dashboard, and the URLs

The API serves the dashboard bundle (`packages/dashboard/dist`), answers 503 until one exists, and picks a rebuilt bundle up on the next reload. Everything meets on one address, `127.0.0.1:1356` (`DEFAULT_API_PORT` in core's `api-address.ts`): the fetcher, the dashboard's dev server and the extension default to it, and the Run button hands its child this API's own address in `POSTINGWATCH_API_URL` and the press time in `POSTINGWATCH_RUN_STARTED_AT`. Until 2026-09-29 the fetcher defaulted to 3001 while `pnpm start` listened on 1356, so a fetch from a `pnpm start` API reached nothing.

| Command | Serves | URL |
| --- | --- | --- |
| `pnpm start` | [scripts/start.ts](../../../scripts/start.ts), from `dist/postingwatch.mjs`, rebuilt first when stale: installs uv and the sidecar's packages, rebuilds a stale bundle, then runs the API in its own process | `http://127.0.0.1:1356` |
| `pnpm api` | the API alone, with none of that | the same |
| `pnpm dashboard` | only builds the bundle, which the running API serves | the same |
| `pnpm start` with `PORTLESS` on in the settings | the same API, with a portless alias | also `http://postingwatch.localhost:1355` |
| a phone on the LAN | the API itself, once the settings put `API_HOST` at `0.0.0.0` | `http://<laptop-ip>:1356` |

- `pnpm start` probes `/api/health` first and stands down when an API answers: that one holds the queue and every open dashboard, so it is never restarted by accident.
- A second API on the store would run a second worker: on 2026-09-28 two of them split the model's failures, and neither counted enough to stop the run. One now refuses to start: `claimStore` in core takes an OS file lock on the store before anything touches it.
- Then the API writes a missing `settings.jsonc` from the shell and the defaults, the job sites among them, so a fresh install has every key to read and edit. After the lock, so an API that refuses to start writes nothing; a failed write is logged, since the defaults apply without the file.
- The default URL names `127.0.0.1`, never `localhost`, which may resolve to `::1` while the API holds 127.0.0.1. A wildcard `API_HOST` is dialled on loopback (`getLocalApiUrl`).
- Node cannot resolve `*.localhost` names on Windows ([nodejs/node#50871](https://github.com/nodejs/node/issues/50871)), which is why portless is opt-in.
- HMR: `pnpm api` in one shell and `pnpm --filter @postingwatch/dashboard dev` in another (port 5173, `/api` proxied to the API). The dev server stays off portless: behind the proxy it has to reach the API as a second named app and rewrite `Host`, or the proxy loops back into vite.

### portless

`PORTLESS=1` makes `pnpm start` start a [portless](https://portless.sh) proxy and register `postingwatch.localhost` as a static alias to the API's port (`portless alias --force`), so the name survives API restarts without portless owning the process.

- Plain HTTP on 1355, one proxy for every project's `.localhost` names: a port under 1024 makes portless auto-elevate with `sudo` and [spawn the child as root](https://github.com/vercel-labs/portless/issues/287), and HTTPS would put a generated CA in the system trust store. On Linux, `*.localhost` already resolves to 127.0.0.1 through glibc's `myhostname`.
- A phone uses the bare port, found 2026-09-23 on Android 10. Portless reaches the LAN only in `--lan` mode, as `<name>.local` over mDNS, which Android resolves from 12 on. A bare IP gets "No app registered", because routes match the exact hostname. `--lan` also moves the whole proxy to `.local`, so every `.localhost` URL answers 404 until it is turned off.
- No auth, so the firewall decides who gets in: ufw allows tcp 1356 from `192.168.100.0/24` only.
