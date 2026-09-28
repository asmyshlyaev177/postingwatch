# API

Express, one process, with the classifier worker started beside it
([index.ts](./index.ts)). It binds to `127.0.0.1` unless `.env` sets `API_HOST`
(the phone's way in, below), and has no auth. CORS is
answered only for `chrome-extension://` / `moz-extension://` origins, and bodies
are JSON, so a page on any other site cannot queue jobs or spend LLM calls.

Every body and query is parsed with the zod schema in
[contract.ts](./contract.ts) before a handler runs; a 400 names each issue. The
same file's inferred types are what the fetcher's `client.ts`, the dashboard's
`api.ts` and the extension speak — the API is described once and the types come
off it.

[markdown.ts](./markdown.ts) is not the server's: it is the one writer of
`JobFacts.description`, which the fetcher and the extension import so both send
the same markdown. It lives here because both already depend on this package.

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

`.env` is read once, at start, and nothing reloads it — a reload takes the file
over the process environment, and a test or a scratch run relies on that
environment to keep the model and the notifier out of the loop. The settings the
dashboard edits live in `settings.jsonc` instead (see
[core](../../core/src/CLAUDE.md)), and `PATCH /api/settings` applies them to the
running process without one.

## Routes

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/api/health` | fetcher, serve.sh, dashboard | `{ok, degraded, threshold, maxAgeDays, modelOutage}`. The fetcher's reachability check; the dashboard labels its default range with `maxAgeDays`. `modelOutage` is `{since, jobs, lastError}` while the model is down, else null. |
| POST | `/api/links` | fetcher | `{urls}` → `{unseen}`: neither on record nor claimed by a running fetch. Claims them, in memory, until the fetch reports finished (6 h at most). |
| POST | `/api/jobs` | fetcher, extension | `JobFacts` → `{status: 'queued', id, ghost}` (202), or `{status: 'known', id, ghost}` when the URL or its landing page is on record. `ghost` is the stored likely-ghost verdict `{verdict, signals}`, null for a known URL with no job; the extension marks the posting with it. A known URL sent with `skipReason: 'closed'` (the extension reading a closed posting) is recorded as a second look. |
| POST | `/api/fetch/state` | fetcher | `{active, walls}` (204). A run declared active holds the digest and clears a model outage, which resumes the queue; ending one releases the digest, hands over the sites that were blocked, and frees the links it claimed but never submitted. |
| GET, POST, DELETE | `/api/fetch/run` | dashboard | The run control. GET `?runId=&since=` reads `{runId, outcome, startedAt, endedAt, exitCode, from, lines}`; POST starts `pnpm fetcher` (202) or 409 if one is in flight; DELETE stops it (202) or 409 if none is. All three answer the same shape. However the run ends, the API reports it ended as `/api/fetch/state` would: a stopped run is killed before it can say so itself. |
| GET | `/api/fetch/log` | dashboard | SSE: the run's output, one `FetchRunState` frame per batch. Opens with the backlog from `?runId=&since=`. |
| GET | `/api/jobs` | dashboard | `?status=&ghost=1&q=&days=&before=&limit=` → `{items, next}`, newest first, keyset paged on the id. `days` windows `created_at`: omitted = `MAX_AGE_DAYS`, 0 = all time. `ghost=1` keeps likely ghosts only; any other value is a 400, since `z.coerce.boolean` would read `false` as true. `status` is the status a job reads as, which `GHOST_AS_DROPPED` changes for a ghost. |
| GET | `/api/jobs/:id` | dashboard | One job for its page: the row `/api/jobs` lists, plus `facts`, the submission as received (description and page text included), which the list leaves out for size. 404 once it merged into another job or was pruned, 400 for an id that is not a positive integer. Registered after `/api/jobs/counts`, which it would otherwise read as an id. |
| GET | `/api/jobs/counts` | dashboard | `?q=&days=` → `{pending, processing, passed, dropped, geo, failed, ghost}`: what each tab holds, under the list's window and search. `ghost` is not a status: those jobs are counted under their statuses too, so a total sums the six statuses only. |
| GET | `/api/site-health` | dashboard | `?days=` → one `SiteReport` per site the window or `site-health.json` knows, problems first: page-kind counts, the listing streak and any wall, `problems` (core's thresholds, [health](../../core/src/health/CLAUDE.md)), `shares` (the share each parse problem was read on), and the first five postings behind each count. `days` as `/api/jobs`. |
| GET | `/api/urls` | fetcher | Every URL on record; the ATS registry mines board tokens from it. |
| GET | `/api/rechecks` | fetcher | `?site=` → `[{id, url}]`: the site's passed and geo jobs due a second look for a closure, 2 h to 3 days after posting, once a day, until one is found closed. |
| POST | `/api/jobs/:id/recheck` | fetcher | `{closed}` (204; 404 for no such job). Dates the look; a closure within 3 days of posting joins the ghost verdict, and the row is pushed to the dashboards. |
| GET, POST, PUT | `/api/ats/boards` | fetcher | The ATS board registry. GET lists every board with its last read; POST `{boards: [{provider, token}]}` registers new ones → `{added}`, known ones left as they are; PUT `{boards: [AtsBoard]}` records how a sweep's reads went (204). |
| GET | `/api/events` | dashboard | SSE: `{type:'upsert', job}` on submit and every verdict, `{type:'remove', id}` on a merge, `{type:'model'}` when the model goes down or a run clears it. |
| GET | `/api/options` | dashboard | `{languages, locations, companies}`: what the settings form suggests. Languages are what the detectors can name, locations are the places on record ahead of the gazetteer, companies are every one seen. ~96 KB, so the form caches it for the session. |
| POST | `/api/settings/test-model` | dashboard | `{model, apiKey?}` → `{ok, ms, error?}`: the Settings button. One request shaped like the classifier's, JSON mode, capped at 16 tokens, with the key typed in the form or else the stored one; nothing is saved and the classifier's route and failure count are left alone. JSON body only, like `POST /api/fetch/run`: it spends money. |
| GET, PATCH | `/api/settings` | dashboard, extension | The editable settings. GET blanks the three secrets and reports `secretsSet` instead. PATCH writes only the keys it carries, so what it leaves out keeps its stored value — which is how a form that never receives a secret cannot clear one. 400 names a bad value; 500 means the file, not the request. The extension reads `workTypes`, `allowedLocations` and `blacklistedCompanies` off GET every minute to cover the LinkedIn cards they would drop. |

The API test starts `createApp()` on a random port with a real worker and a
mocked `classifyJob`, and talks HTTP. Mock core modules by package specifier
(`vi.mock('@jobbot/core/config', …)`); vitest resolves it to the same file the
code under test imports.

## The run control

[fetch-run.ts](./fetch-run.ts) spawns `pnpm fetcher` — the command a terminal
would type, so the workspace filter and `UV_THREADPOOL_SIZE` stay in
[package.json](../../../package.json) rather than being restated. The API is
the long-lived process, so it owns the child; the run reports itself the
ordinary way, through `/api/fetch/state` and the postings it submits.
`fetch-run.test.ts` mocks `node:child_process` — a real run drives a browser,
spends LLM credit and messages Telegram.

Five things about it are load-bearing, and four were found by running it:

- **`detached: true`, and the stop signals `-pid`.** Measured 2026-09-22: one
  run is four processes in the group — `pnpm fetcher`, `pnpm --filter`, the tsx
  cli and the node it execs. SIGTERM to the leader alone strands three, and the
  sidecar's browsers under them.
- **A stop is not a failure.** pnpm traps SIGTERM and exits 1 of its own
  accord, so what the API sees for a requested stop is an ordinary non-zero
  exit. `stopping` is what tells them apart, and it settles the run's `outcome`.
- **The content-type guard reads the header, not `req.is()`.** `req.is()` is
  false when a request carries no body, and the dashboard has none to send — so
  it answered 415 to the only caller it was meant to let through. The guard
  matters because a cross-site page can POST here without a preflight, but
  cannot set `application/json` without one.
- **A run is killed in the API's `shutdown`** ([index.ts](./index.ts)). Detached
  means it would otherwise outlive the process that started it.
- **`/api/fetch/log` is its own stream, not a `/api/events` variant.** That one
  broadcasts the same job event to every dashboard; a log reader needs its own
  cursor, so a mid-run join is caught up and a reconnect resumes rather than
  replaying.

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
  rather than silently wrong.
- **`outcome` is settled here, not inferred from the exit code.** `running`,
  `finished`, `stopped`, `failed`. `exitCode` stays whatever the process
  reported — pnpm exits 1 on a SIGTERM it trapped, so a stop and a failure
  share a code and only the outcome separates them. The log line carries both
  (`[run] stopped (exit 1)`), so nothing is hidden.

## Serving the dashboard, and the URLs

The API serves the dashboard bundle (`packages/dashboard/dist`) and runs behind
[portless](https://portless.sh), a local reverse proxy, so it answers on a
hostname instead of a port anyone else might be holding — 3001 in particular is
contested (state-in-url's Next.js 15 demo wants it too).

| Command | Serves | URL |
| --- | --- | --- |
| `pnpm start` | API + worker, serving the built dashboard, behind portless | `http://jobbot.localhost:1355` |
| `pnpm api` | the same, on the bare port | `http://localhost:3001` |
| `pnpm dashboard` | builds the bundle and serves it alone (`vite preview`), `/api` sent to `pnpm api` on 3001 | `http://jobbot.localhost:1355` |
| a phone on the LAN | whichever of the two serves the dashboard, on its fixed port, once `.env` sets `API_HOST=0.0.0.0` | `http://<laptop-ip>:1356` |

`pnpm start` runs `scripts/serve.sh`, so it serves whatever was built last and
answers 503 until a bundle exists. A running API picks a rebuilt bundle up on
the next reload. The script probes `/api/health` first and stands down if an
API already answers — it holds the queue and every open dashboard, so
restarting it is never done by accident. The probe is an HTTP request rather
than a route lookup on purpose: a crashed server leaves its route behind, and
that one *should* be replaced.

`pnpm dashboard` builds the bundle and runs `scripts/serve-dashboard.sh`: `vite
preview` on the same route and port, with `/api` proxied to `pnpm api`, so the
API's log has a terminal of its own. A second API on the store would run a
second worker: on 2026-09-28 two of them split the model's failures, and neither
counted enough to stop the run. One now refuses to start: `claimStore` in core
takes an OS file lock on the store before anything touches it. The `preview` block of
`packages/dashboard/vite.config.ts` holds four load-bearing settings, read from
the repo's `.env`: `cors: false`, or Vite answers the extension's preflight
itself with no allow header; the host follows `API_HOST`, for the phone; the
proxy targets `127.0.0.1`, since `localhost` may resolve to `::1`; and the
`X-Jobbot-Preview` header, by which the script tells a dashboard it replaces
(`portless run --force`, at Alex's request) from a `pnpm start` API on the same
route, which it leaves running.

For HMR, run `pnpm api` in one shell (port 3001) and
`pnpm --filter @jobbot/dashboard dev` in another (port 5173, proxying `/api`
to 3001). It stays off portless deliberately — a vite dev server behind the
proxy has to reach the API as a second named app, and rewrite `Host` on the
way or the proxy loops back into vite.

Other apps' ports are random (4000–4999); `portless list` prints the mapping.
jobbot's is pinned to 1356 in `scripts/serve.sh`, because the phone needs an
address that does not go through the proxy. Found 2026-09-23 on Android 10:

- Portless reaches the LAN only in `--lan` mode, which serves `<name>.local`
  over mDNS. Android resolves `.local` from 12 on, and 10 never will.
- A bare IP gets "No app registered": portless matches routes by exact hostname
  and always appends the TLD, so no route can be an address.
- `--lan` also switches the whole proxy to `.local`, and every `.localhost` URL
  on it, `developer.localhost` included, answers 404 until it is turned off.
- No auth, so the firewall decides who gets in: ufw allows tcp 1356 from
  `192.168.100.0/24` only.
`scripts/portless.sh` is the only place the proxy port lives, and it pins port
1355 with plain HTTP on purpose: anything under 1024 makes portless
auto-elevate with `sudo` and [spawn the child as
root](https://github.com/vercel-labs/portless/issues/287), and HTTPS would put a
generated CA in the system trust store. Nothing outside `~/.portless` changes —
`*.localhost` already resolves to 127.0.0.1 through glibc's `myhostname`.

`PORTLESS=0 pnpm start` skips the proxy entirely; the API then lands on 3001,
and `DASHBOARD_PORT` still overrides. The fetcher finds it through
`JOBBOT_API_URL` (default `http://localhost:<DASHBOARD_PORT>`).
