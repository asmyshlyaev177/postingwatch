# Core: the classifier and its store

Core never imports the fetcher. It takes `JobFacts` from any source — the
fetcher, the extension — and applies every policy itself. A new fact goes into
`types.ts` and the API's zod contract; a new rule goes into `classify.ts`.

## Classification order

The worker in [queue.ts](./queue.ts): `claimNextJob` → `classifyJob`
([classify.ts](./classify.ts)) → `completeJob`, or `mergeJob` when the simhash
matched a job on record. The gates run in this order:

bot-blocked → empty page → keywords → work type → location → handler skip
reason → blacklist → simhash → stop-word → language → `classifyJobLanguageReq`
→ `classifyJobPage` → age → `classifyIsRemote` → held excluded place →
`classifyJobRelevance` → outside-exclusion → `classifyJobEligibility` →
`classifyJobSalary` → geo hold-back.

A remote posting whose board names an excluded country, while its text says it hires anywhere, passes the location gate held: it drops as `excluded-location` after `classifyIsRemote` unless the model's own answer (`modelReaches`) reaches this applicant. Rule and numbers in [location/CLAUDE.md](./location/CLAUDE.md).

The order and the drop events are the ones the old scraper ran; only the phase
boundary moved.

**The worker runs `CLASSIFY_WORKERS` loops, 5 by default.** At 3, a fetch run's postings waited in the queue behind the model. In the 2026-10-02 run, 37 postings were dropped for missing keywords, a check made before any model call, yet they waited 347 s on average and 969 s at most between submission and verdict. Re-check with `sqlite3 -readonly data/jobbot.db "SELECT COUNT(*), AVG(classified_at - created_at) / 1000, MAX(classified_at - created_at) / 1000 FROM jobs WHERE reason = 'no-keywords' AND datetime(created_at / 1000, 'unixepoch') BETWEEN '2026-10-02 07:06' AND '2026-10-02 07:15'"`. The local llm-queue answers one request at a time, so there the extra loops only wait in its queue, and that wait counts toward the 120 s timeout.

## The digest restarts on submissions, not only on verdicts

[digest.ts](./digest.ts): every submission and every settled job restarts a
quiet window (`NOTIFY_DEBOUNCE_MS`, 60 s). When it elapses with the queue
empty, everything passed-but-unnotified goes out as one `sendNotification`,
with the auth/bot walls of runs finished since the last one.

**A submission restarts it whatever the verdict.** The extension re-submits
every posting you scroll past, and a `known` queues nothing and settles
nothing — counting only settles let the digest fire mid-session. Delivery
failure leaves it all unmarked and retries in five minutes.
`TELEGRAM_STREAM_ENTRIES` sends each passing job as it settles instead.

**A declared fetch run holds it as well.** The fetcher is a separate process, so
the queue draining says nothing about whether it is still working — a captcha
wait or one slow site is a minute of silence the digest read as the end of the
session. `POST /api/fetch/state` marks a run in flight and `markFetchIdle` ends
it, carrying that run's walls so they arrive in the digest instead of as their
own message. `FETCH_ACTIVE_TTL_MS` (15 min) is the backstop for a fetcher that
dies before it reports the end; `tests/e2e/notifications.test.ts` covers both.

## The remote gate answers two questions

`classifyIsRemote` (IS_REMOTE_PROMPT) emits facts — `{isRemote, hiringScope,
locations}` — and [remote-scope.ts](./remote-scope.ts) scores them, the same
facts/policy split as RELEVANCE_PROMPT:

- **`isRemote: false`** (in-person attendance required after hire) → ordinary drop.
  A handler-confirmed remote work type (`workTypeConfirmed`) outranks the model
  here, but the call still runs — the badge says nothing about where they hire.
- **`geoOk: false`** — the employer hires only in places out of reach (fewer than
  `REMOTE_SCOPE_MIN_LOCATIONS` named places, none of them in `ALLOWED_LOCATIONS`,
  not advertised worldwide). **Not a drop:** the job is withheld from email and
  Telegram and logged as `scraperGeoRestricted`, which the dashboard shows under
  its own "Geo" filter with a badge naming the places. Applied last, so that
  bucket holds only jobs that were otherwise a match.
- A posting stating no geography at all passes (fail-open) — silence is not a
  restriction.
- **Global-hiring signals** are read deterministically, not left to the model.
  `isWorldwideRegion()` treats "globally distributed team", "async-first",
  "fully distributed", "team spans 13 countries", "any timezone" as borderless —
  but never bare "distributed" (`distributed systems` is in half the backend
  postings on earth). And `hasGlobalHiringClaim()` runs over the posting BODY:
  an unqualified "work from anywhere" overrides a country the model inferred
  from a working-hours line or the company HQ (chess.com: "100% remote (work
  from anywhere!)" + "overlap with US Eastern" → the 8b answered "United
  States"). Two guards keep that override honest — it does not fire on the
  qualified form ("work from anywhere **in Europe**" names a place), and an
  explicit rule ("accepting applications from LATAM countries", "must reside
  in…") outranks it, because "Work From Anywhere" is also a *perk* companies
  list next to the gym membership.
- **A region is not one place.** [location/regions.ts](./location/regions.ts)
  maps the region names postings hire by (EMEA, Europe, CEE, CIS, LatAm, APAC, EU,
  Nordics, DACH…) to their member countries; a region that COVERS an
  `ALLOWED_LOCATIONS` entry passes on its own ("Remote — EMEA" from Tbilisi),
  and one that doesn't (LatAm, APAC) counts as a single place toward the
  breadth threshold. The sets follow **recruiting** usage, not UN M49 — M49 files
  Georgia, Armenia, Azerbaijan, Turkey and Cyprus under Western Asia, so an
  off-the-shelf continent dataset answers the wrong question here. That's why the
  map is hand-written; the transcontinental members are listed explicitly.

Bench: `pnpm --filter @jobbot/llm-bench eval:isremote`
(`scripts/llm-bench/isremote.eval.ts`) scores both halves against
`fixtures/isremote-cases.json`; the ACTIVE prompt there is the source of truth
and is mirrored verbatim into `.env`.

## LLM access goes through the shared llm-queue service

All text classification in [ollama.ts](./ollama.ts) is a **plain `fetch` to the
shared llm-queue service**, a sibling repo (`POST
config.llmqUrl/v1/chat/completions`, default `http://localhost:11500`), not
Ollama directly. The request is OpenAI-shaped (`messages` + `response_format`),
with `priority`/`numCtx` as llm-queue body extensions. jobbot does **not**
depend on the llm-queue package — it is purely an HTTP client of the running
service (`llm-queue serve`, a sibling pkg). The service owns the single loaded
model + context window and already serializes, retries, and times out every
request from jobbot **and** the li-slop-filter extension through one queue, so
this side has no local queue — just `serviceChat()` + `jsonrepair` + local
`truncate()`.

Why a shared service: hitting Ollama directly with a different model — or the
same model at a different `num_ctx` — makes Ollama unload/reload the runner on
every alternating call (model thrash). Every request sends our `numCtx`
(`config.ollama.numCtx`); the service runs the model at the **high-water max**
across all clients and never drops below it, so it loads up at most once. So
`config.ollama.{model,url}` no longer drive classification (the service does);
jobbot's `numCtx`/`maxPageChars` only size the `numCtx` request + local input
truncation.

Setup: `OLLAMA_MODEL=granite4.1:30b llm-queue serve` (one instance, shared with
the extension; `num_ctx` auto-raises to the largest client, so setting
`OLLAMA_NUM_CTX` on the service is optional). Nothing in a run talks to Ollama
**directly** any more: the last caller that did was the Turnstile vision solver,
since deleted. `config.ollama.*` now only sizes the service request and the
local truncation, plus the llm-bench scripts.

### Two routes: paid+merged → local+per-gate → free rotation → hard-fail

There are **two prompt strategies**, and which one runs is a property of the
endpoint, not of the caller:

- **Paid OpenRouter → ONE merged prompt per job.** The text is `MERGED_PROMPT` in
  `.env` like every other prompt; [merged-prompt.ts](./merged-prompt.ts) only
  fills its `{{langs}}`/`{{minMonthly}}`/`{{minAnnual}}`/`{{minHourly}}` placeholders
  (`{{}}`, not `${}`, so nothing downstream tries to expand them). All seven facts in
  a single call, ~2.2× fewer input tokens than the split calls. Blank it and the paid
  route is skipped.
- **Local llm-queue / free OpenRouter → the six per-gate prompts.** An 8b measurably
  loses accuracy when asked all seven at once; a capable paid model does not
  (`pnpm --filter @jobbot/llm-bench eval:merged`: 99% at gemini-3.1-flash-lite
  over 35 tricky postings). That bench defaults to `OPENROUTER_PAID_MODEL`, so it
  always measures what production sends — it used to hardcode a model the scraper
  had stopped using.

**`resolveLlmConn()`** picks the endpoint every `serviceChat()` uses and caches it
in the `activeConn` module state. The cascade:

1. **Paid OpenRouter** — `OPENROUTER_PAID_MODEL` + `OPENROUTER_API_KEY` + a non-blank
   `MERGED_PROMPT`, with `/v1/models` reachable → use it, `merged: true`. This is the DEFAULT route
   (`paidModel` defaults to `google/gemini-3.1-flash-lite`) and it **outranks a healthy local
   llm-queue**. The `/v1/models` probe is what stops an unreachable provider from
   shadowing a working local service.
2. **Local llm-queue** — `pingLlmService()` (`GET /health`) answers → use it (no
   auth, no `model` field, `priority`/`numCtx` extensions sent).
3. **Free OpenRouter rotation** — `OPENROUTER_API_KEY` set and its `/v1/models`
   reachable → `config.openrouter.{url,apiKey,model}` (Bearer auth + a `model`
   field, no llm-queue extensions). A **blank** `OPENROUTER_MODEL` seeds free-model
   rotation from the provider's free `/v1/models` (`pricing` 0 + `response_format`
   support + **text output only** — audio/image models like Lyria are dropped),
   advancing after two consecutive *non-429* failures — the same third-party
   mechanism as the li-slop-filter extension's service-worker.
4. **None** → `resolveLlmConn()` **throws**.

**Running out of credit demotes the run, loudly.** A `402` (or an explicit
`insufficient credits` message, which OpenRouter also returns as a 200 with an
error body) triggers `demoteFromPaid()`: a desktop notification via
`notifyDesktop` ([notifier.tsx](./notifier.tsx)), an `error` log line, then
`activeConn` switches to the local llm-queue and the failed call is **retried**
there.
Latched, so parallel scrape workers notify once. If llm-queue is also down it
notifies and lets the call fail open rather than looping.

**One merged call per job, not per gate.** `classifyCandidate` wraps its body in
`withJobFacts()` ([ollama.ts](./ollama.ts)), an `AsyncLocalStorage` scope
holding one memoized promise. On the merged route the first gate to run issues the
call and the other five read fields off it; on the local route the scope is inert.
That's why the gate functions keep their signatures and `classifyCandidate` reads
identically on both routes — same drop order, same NDJSON events. `classifyLocationCountry`
and `generateMatchPhrase` stay separate calls on both routes: one maps a short
location string, the other is generative.

**A parsed answer is not automatically an answer.** Models sometimes return a
well-formed but EMPTY `{}`. `JSON.parse` accepts it, every field reads `undefined`,
and `isRemote: undefined` scores as "not remote" — which DROPPED the job instead of
failing open. `hasMergedFacts()` rejects a response carrying none of `MERGED_FIELDS`,
and `classifyIsRemote` rejects one with no `isRemote` on **either** route; both map to
`null`. `classify()`'s `build` callback may return `null` to say so. Roughly
7% of gpt-oss-120b calls came back factless in benching, so this is not a rare path.

**No answer is not a verdict.** A merged call that fails is `null` to every gate at
once, so the isJob gate throws `NoModelAnswerError` and the worker tries the job
again, `LLM_RETRY_MS` apart, instead of dropping it or passing it unread. Read as
`isJob=false`, those nulls were 18 of 54 `isJob=false` drops on 2026-09-27/28, all
120 s timeouts of `z-ai/glm-5.3-flash`, real postings among them. Re-check with
`grep -h 'classifyMerged failed' data/api-*.log | wc -l`.

**The model is down after two jobs in a row, not two calls.** A refusal (an unknown
model name, a rejected key) counts at the first job: on 2026-09-28 a mistyped model
name failed every call, yet only one posting reached the model in a whole run, so a
rule of two never fired. The next fetch run to declare itself active
(`/api/fetch/state`) is the go-ahead, so there is no resume button (Alex's call). A
run started from a terminal is not stopped, since the API does not own it; its
postings wait in the queue.

Only a run launched after the outage began is the go-ahead, and its report says when
(`startedAt`). The run the outage stops declares itself active as it starts, and in
1 e2e run of 4 on 2026-09-29 that report reached the API after the refusal, so the
held posting was asked again. The Run button hands its child the press time in
`JOBBOT_RUN_STARTED_AT`: the fetcher's own process starts 0.25 s later on an idle
machine (2026-09-29), time enough for an outage that stops it. A run from a terminal
reports its own process start.

**One API per store.** The model's streak and the link claims live in the API's
memory, and its start re-queues whatever a dead process left mid-classification, so a
second API on the store would take the first one's jobs in flight and split its counts
(on 2026-09-28 two did, and neither stopped the run). `claimStore`
([store-lock.ts](./store-lock.ts)) takes `data/api.lock` before anything touches the
store; a second API exits naming the first one's pid. The lock is SQLite's exclusive
locking mode, an OS file lock, rather than a pid file: the OS lets go of it however the
process ends, `kill -9` included, so nothing goes stale and no reused pid can hold it.

**Rate limits (OpenRouter free tier).** The free tier caps **20 req/min across ALL
free models account-wide** (`free-models-per-min`) + 50/day (1000/day at ≥$10 lifetime
credit); jobbot fires ~7 calls/job so it's hit fast. Rotating free models can't beat
an account-wide 429, so `serviceChat` doesn't rotate on 429 — it reads `X-RateLimit-Reset`
into a module-global cooldown (shared across scrape workers) and then, on the next call:

- **`OPENROUTER_PAID_MODEL` set** → `resolveModel` routes to it for the cooldown window
  (paid isn't free-rate-limited), no wait — you pay only for the per-minute overflow.
  Only reachable when the run is on route 3, i.e. the paid endpoint failed its probe.
- **else** → wait out the window if it resets within `OPENROUTER_RATE_LIMIT_WAIT_MS`
  (per-minute cap, ≤60s), else fail open to `null` (the per-day cap resets at UTC
  midnight, far beyond the wait). Bounded by `MAX_LLM_ATTEMPTS` so it can't spin.

It runs on **two entry points**, so *every* LLM action gets the fallback:

- **The worker** — before classifying a claimed job, but only when
  **`llmInUse()`** (some `*Prompt`/salary/language/location gate is enabled). A
  throw puts the job back to pending and the worker waits 30s before trying
  again, so nothing is ever classified with every gate failing open — the queue
  simply holds until an endpoint answers. With every gate disabled no model is
  needed and resolution is skipped (keeps the structure-only E2E green).
- **Everything else** — `serviceChat` **lazily** resolves when `activeConn` is unset:
  ad-hoc scripts and the benches. Here the throw maps to `null` (fail-open) so a
  missing model doesn't crash the caller.

## Settings: two files, one order of precedence

Configuration is read from three places, and the later one wins: **`.env`**,
then **`settings.jsonc`**, then an explicit `VAR=x` on the command line. The
snapshot that enforces the last step is taken in
[config.ts](./config.ts) before either file is read — a test and a scratch run
both rely on their environment beating whatever is on disk.

`settings.jsonc` holds only the keys the dashboard can edit
([settings.ts](./settings.ts) names them). The API writes it at start when it
is missing (`ensureSettingsFile`, after the store lock), and a save writes it
too, seeded from whatever the shell, `.env` and the defaults then provide, so
there is nothing to migrate by hand; the `.env` copies of those keys stop
deciding anything from that point. A key added later reads its default until
the next save writes it in.
It is gitignored — it holds the API key, the bot token and the SMTP password —
and written `0600`, the temp file included.

Four things about the write are load-bearing:

- **`MERGED_PROMPT` is stored as an array of lines**, joined with `\n` on read
  and split again on write. JSONC has no multi-line string — a backtick is a
  parse error, not a template literal — so the alternative is one escaped run
  the length of the prompt, which nobody can read or edit in place. The split
  is keyed on `MULTILINE_KEYS`; every other array is a list and joins on `,`.
  A single-line prompt stays a plain string.
- **JSONC, edited through `jsonc-parser`'s `modify`, not re-serialized.**
  Comments and any key added by hand survive an edit. `.env` cannot hold these
  values at all: dotenv strips backtick quotes without unescaping and rewrites
  the body inside double ones, so a prompt containing a code fence — which
  `MERGED_PROMPT` is the obvious candidate for — has no spelling that round-trips.
- **A write is a rename over a temp file**, because that file is the only copy
  of three secrets and a torn write loses them.
- **The file is never read back to apply a change.** `writeSettings` puts the
  submitted values straight into `process.env` and calls `rebuildConfig()`,
  which re-reads the environment into the object every module already imported.
  Reading the file instead would reintroduce the precedence bug above.

**A hand edit counts without a restart.** `reloadSettings()` reads the file
again before a fetch run starts and before `GET /api/settings` answers. A run
takes its settings from the API's environment, which it counts as set in the
shell, so without the reload it walked the list the API started with; and a form
seeded from that copy wrote it back over the edit on save. The reload never
reads `.env` and never touches a key set in the shell (`reloadSettingsFile` in
config.ts), a key the file drops falls back to `.env` or its default, and a
file that does not parse is skipped with a warning. It drops the LLM route only
when the route's inputs changed: resolving one probes the provider, and the
extension reads the settings every minute. What it cannot catch is a hand edit
made while the Settings page is open, which that page's save still overwrites.

A change reaches a running worker because nothing captures `config` at import
time — every read is `config.x` at call time. The one exception was the LLM
route: `resolveLlmConn()` caches its choice in `activeConn`, so a new API key
would have been invisible until a restart. `writeSettings` calls
`resetLlmConn()` for exactly that reason.

### The job sites

`JOB_SITES` is the list the fetcher walks, a URL per line, stored as an array of lines like `MERGED_PROMPT` and joined on `\n`: a URL may hold a comma.

- **A comment is a line of the value, not a JSONC comment.** `modify` replaces a key's whole value, keeping the comments around the key and dropping any inside it, so a `//` line survives a save only as data. [job-site-lines.ts](./job-site-lines.ts) holds `COMMENT_MARKER` and the line reader, and imports nothing, so the dashboard's Ctrl+/ bundles the same marker the fetcher skips.
- **A URL line holds the address and nothing else.** `new URL` takes a space in a path, so `https://a/jobs // note`, the old `sites.jsonc` habit, would be walked as one broken address. `isWebAddress` refuses whitespace and any scheme but http(s); the save names each bad line (five at most, then a count, since a pasted page would otherwise make a 1 MB 400), and the fetcher skips and logs one that a hand edit let through.
- **32,000 characters at most**, for `MERGED_PROMPT` too: a fetch run is handed both as environment variables, which Windows caps at 32,767 characters and Linux at 128 KB.
- **The default list is `DEFAULT_JOB_SITES`** in [default-job-sites.ts](./default-job-sites.ts): the boards `sites.jsonc` used to hold, notes and switched-off boards included. It is what an install without the key walks, and what a seeded file starts with.
- **Unset means real boards.** Anything that runs the fetcher on scratch settings sets `JOB_SITES` itself: the e2e harness blanks it and hands each run its own list.

### What the form suggests

`readOptions()` assembles the three autocomplete lists, and each is something
this process can vouch for, so a chosen value cannot miss what it is matched
against. Languages come from `supportedLanguages()` — franc's trigram models
plus what cld3 can report — because a language outside that set can never be
detected, which is why the form refuses a custom one there.

Locations are the places already on record first, then `gazetteerNames()`:
countries, ISO-3166-2 subdivisions and cities over 100k. Two things about it:

- **Country names come from `select: 'alias'`, not the default.** ISO's short
  names are "Russian Federation", "Czech Republic", "Islamic Republic of Iran",
  and no posting writes those. Alias still leaves "Moldova, Republic of" and
  "Korea, Republic of" inverted.
- **The city list has no aliases**, so it holds "Bengaluru" and not "Bangalore".
  A location the list does not know is still typeable — the field takes custom
  values precisely because no gazetteer covers how postings actually write places.

No city package was added for this beyond `city-timezones` (7.3k cities with a
population field). The alternatives are 6–19 MB and `cities.json` and
`country-state-city` carry no population at all, so neither can be filtered down.

`TELEGRAM_ENABLED` and `EMAIL_ENABLED` unset mean "follow the credentials", so a
config written before the toggles existed keeps notifying. Both are read through
`isTelegramEnabled()` / `isEmailEnabled()` in [notifier.tsx](./notifier.tsx),
which is what the digest's streaming check uses too — switching a channel off in
one place turns off every path that sends on it.

## A likely ghost is flagged, never dropped by a gate

[ghost.ts](./ghost.ts) stores `ghost` (`ghost | clear | unknown`) and its
`ghost_signals` on the row at submit, so `POST /api/jobs` answers with it. About
1 in 5 postings is a ghost (Greenhouse 18-22% a quarter, Ng 2024 up to 21%), and
every signal also fires on honest postings, so the flags are recorded and never
drop a job.

| Signal | Weight | Fires when |
| --- | --- | --- |
| `closed` | 2 | found closed within 3 days of posting: at the first look (`skipReason` `closed`), by the extension reading a posting on record, or by the fetcher's second look |
| `intermediary` | 2 | the poster hires for someone else: "on behalf of", "our client is", an unnamed "leading company is seeking", "the marketplace that connects" |
| `reposted` | 1 | `posted` starts "Reposted", or the first 600 chars of the text carry the label |
| `stale` | 2 | posted 30+ days before `created_at`, not before today: the backfill is months late |
| `evergreen` | 2 | the posting says it is no live vacancy |
| `template` | 1 | LinkedIn's generator headings: Company Description, Role Description, Qualifications |
| `sibling` | 1 per earlier listing, 2 at most | same site, company and `titleKey`, created 1-60 days earlier, with a parsed body |
| `newUrl` | 1 per relisting, 2 at most | a merge from the same `site` 3+ days after the job |

- A score of 2 is a ghost. Below it, a page too thin for the relevance gate is `unknown`. A status-only entry or a bot wall is always `unknown`.
- The second look: `listRecheckCandidates` names passed or geo jobs of a site 2 h to 3 days after posting, not looked at for 20 h and not yet found closed; the fetcher reads each LinkedIn guest page over plain HTTP at the end of a run ([recheck.ts](../../fetcher/src/recheck.ts), 60 a run, 3 s apart) and `recordRecheck` dates the look and adds `closed`. Surveyed 2026-09-23: of 145 LinkedIn postings on record (the last three days' passed and geo, plus the blacklisted ones) 30 had closed, 12 of the 36 posted 24-48 h before. HexWorld 3427 and Hawksworth 2415 were among them.
- The blacklist is not a signal. Alex blacklists boards and agencies for posting ghosts, so their 115 rows on record are the labelled set the phrase lists were measured against. `intermediary` hit 42 of those rows and 78 of the 2,770 others, every one a board or an agency; 14 were passed or geo, all agencies. A blacklisted company is dropped by its own gate anyway.
- A sibling counts each earlier listing, because on record the roles listed twice or more before were agencies relisting one role (Hawksworth, Scoutit, Sourcebae, Accountingfly). The earlier row needs a parsed body: Phenom career pages parsed as a JSON blob titled "Single Position", four of them at Infineon, and read as one role relisted.
- The evergreen list is narrow on purpose. On 2026-09-23 the broad phrases matched page chrome and boilerplate far more than ghosts ("always looking for" 22 postings, "talent pool/community" 31, "future opportunities" 17). The kept list hit 9 postings, and each said it was no live vacancy. Review new hits with `sqlite3 data/jobbot.db "SELECT id, ghost_signals FROM jobs WHERE ghost_signals LIKE '%evergreen%'"`.
- A sibling must share the site, because most cross-site pairs were one posting reaching a second board days later. Circle had one Google copy, then eleven LinkedIn copies two days on.
- `newUrl` compares `site`, not the host, because the fetcher's LinkedIn rows arrive from `in.`, `se.` and `br.linkedin.com` under one site.
- A merge carries the merged row's signals into the job, all but `sibling`, which named the job itself. Otherwise a repost the extension marked would read as clear once merged into its original.
- `GHOST_AS_DROPPED` applies at read time through `shownStatusSql` in [jobs.ts](./jobs.ts). The list, the counts, the digest and the Telegram stream read a passed or geo ghost as dropped, and turning it off restores every row. A ghost it held back was never notified, so turning it off lets the next digest send it.
- A sibling names its earlier listings as data (`jobs`) as well as in its text, for the job page to link. v6 read them out of the stored text rather than assessing again, because a second look's `closed` and a merge's `newUrl` are stored nowhere else; on a copy of the live store (2026-09-25) it read all 125 sibling signals back.
- The API backfills rows with no verdict at start (`backfillGhosts`), and v5 nulls every verdict because the signals changed. On 2026-09-23 a copy of the live store held 2,972 rows: 307 ghost, 2,535 clear and 130 unknown; 167 ghosts were `stale` alone and 111 `intermediary` alone, and 17 passed or geo ghosts had more than `stale`. Re-check with `sqlite3 data/jobbot.db "SELECT ghost, COUNT(*) FROM jobs GROUP BY ghost"`.
- A salary-law check is left out on purpose, because it needs a jurisdiction table and remote postings blur which law applies. "No named team" is left out because it fires on most postings. A company's posting volume is left out because Stripe, Twilio and ServiceNow list as many roles in three days as the boards do.

## Logging is NDJSON, but the dashboard reads the database

`data/api-<id>.log` and `data/fetch-<runId>.log` are **one JSON record per
line**, one file per API process and per fetch. They are for debugging now: the
dashboard reads runs and jobs from `data/jobbot.db` through the API, and the
drop reason it shows is the `reason` the classifier stored, not a parsed line.

- **[debug.ts](./debug.ts)** is the sink. `log(msg, level)` writes a free-text
  record; `logEvent(event, fields, msg, level)` writes a structured one.
  `startRun(id, prefix)` opens the file and prunes older ones of the same
  prefix; each process wires `fmt.setLogEvent`.
- **[log-formats.ts](./log-formats.ts)** declares the structured events. A drop
  entry also exposes `reason(args)`, and `classify.ts` stores exactly that string
  on the job — one definition for the log line and the dashboard badge. Add a
  drop there, never as a bare string.
- **`site` is attached automatically.** `scrapeSite` runs inside
  `withSite(site.name, …)` (AsyncLocalStorage), and the worker classifies under
  `withSite(job.site, …)`. Sites scrape in parallel and interleave in one file —
  never infer the current site from a preceding line.

## Storage / dedup (subtle — read before touching)

One SQLite file, `data/jobbot.db` ([db.ts](./db.ts), better-sqlite3, WAL,
`PRAGMA user_version` 8). Only the one store in use is carried forward (Alex,
2026-10-03): a version-7 file has each stored `workType` turned into a
`workTypes` list, and an older one is refused at open. Three tables:

- **`jobs`** — one row per posting: status `pending → processing → passed |
  dropped | geo | failed`, the verdict, and the submitted `JobFacts` as JSON,
  never cleared (the text body lives there). [jobs.ts](./jobs.ts) owns intake
  and the list; [queue.ts](./queue.ts) the verdicts.
- **`urls`** — every address ever listed: canonical URL, its own simhash,
  recency, and the job it belongs to (`job_id`, null only for rows carried
  over from the run-based layout). [urls.ts](./urls.ts) owns it. `canonicalUrl`
  ([url.ts](./url.ts)) drops the query string *except* an id-carrying param
  (`?jk=`, `?jobId=`) — stripping it collapsed every Indeed posting into one
  `/viewjob` row.
- **`ats_boards`** — the employer boards the ATS sweep reads (`provider` +
  `token`) and how each last read went (`lastPolledAt`, `misses`, `etag`).
  [ats-boards.ts](./ats-boards.ts) owns it; the fetcher reaches it only through
  `/api/ats/boards`. A table of its own, not derived from `urls`, because that
  record is pruned and a board found once must outlive its postings.

Known ⇔ a row in `urls`, by canonical URL. One job has many addresses: the
listed link, the landing page after a redirect, and every copy whose page
fingerprinted the same. No id is guessed from the path any more: `jobIdKey`
(the longest digit run, so two postings under `/2026/` shared it) is a display
id for logs and the digest, and a second spelling of a known posting costs one
detail fetch before simhash merges it. The rules:

- `filterLinks` answers only what is neither on record nor claimed. Claims are
  an in-memory map in `jobs.ts`, keyed by canonical URL, per database: two site
  workers of one fetch cannot both fetch a job, and a fetch that dies leaves
  nothing behind. The fetch reporting finished releases what it never
  submitted, so links over `MAX_DETAIL_FETCHES` or whose page failed are the
  next fetch's; boards list newest first. Held the full six hours, such a link
  was skipped by every run in between (e2e, 2026-09-23); six hours now bounds
  only a fetch that dies unreported.
- `submitJob` puts the listed and the landed URL on record with the new job in
  one transaction, and answers `known` instead of queueing when either already
  is. Nothing is classified twice.
- At classification the page's fingerprint is compared against every URL
  fingerprint (`findSimhashDuplicate`: a query, no cache; the job's own URLs
  are skipped so a requeued job never matches itself). A hit on a URL with a
  job is a `duplicate` outcome: `mergeJob` moves the URLs over and deletes the
  row. A hit on an imported URL (no job) is a drop, and the URL joins the job.
  Only a parsed description (200+ chars) is stored as a fingerprint, on the URL.
  The fingerprint is taken from the description's plain text (`markdownToText`),
  never the markdown: a board that numbers a 12-item list and one that bullets it
  would otherwise sit 24 bits apart on a short posting, past the threshold of 16.
- A fingerprint gives each distinct word one md5 vote and matches within 16
  bits. On a copy of the store (2026-09-27, 4,519 postings, pairs labelled by
  shared 3-word runs), a vote per occurrence let common words set most bits:
  unrelated postings sat 36 bits apart, long ones 27, the closest 5, and 390 of
  949 merges joined unrelated postings. Now they sit 55 apart, the closest 25,
  and 99% of near-identical copies stay within 16.
- v7 took each job's own fingerprint again from its description and dropped the
  rest, which have no text on record (merged copies, imports): on the live store
  2,228 of 6,109 stayed, in 1.6 s. A pile of merges just under 16 means unrelated
  postings merge again:
  `grep -h '"scraperMergeSimhashDup"' data/api-*.log | grep -o '"distance":[0-9]*' | sort | uniq -c`
- Housekeeping, in `packages/api/src/index.ts` at start and every 24 h:
  `pruneUrls` deletes URLs past `SEEN_TTL_DAYS`, then jobs left with no URL
  (re-listing bumps `last_seen_at`); `reclaimFreePages` hands the freed pages
  back (`auto_vacuum = INCREMENTAL`, set at open, one rebuild for a file
  without it); `backupIfDue` takes a snapshot when the newest archive is a day
  old.
- Backups follow x-profile-location's order in [backup.ts](./backup.ts):
  `VACUUM INTO` from a read-only connection, integrity_check plus counts on the
  copy, gzip, integrity_check on the live file, and only then the rotation
  (keep 5). Never prune before the copy is verified. `pnpm restore` refuses
  while the API answers, because the file it holds open would not be the one
  restored.
- An API that dies mid-classification leaves `processing` rows;
  `recoverProcessing` requeues them at startup. Notification is durable too:
  `notified_at` is set only after `sendNotification` returns.
- `claimNextJob` is one `UPDATE … RETURNING`, so concurrency is safe without a
  lock. Don't add an in-memory queue in front of it.

## Tests

Store tests use an in-memory database: `openDb(':memory:')` in `beforeEach`,
`closeDb()` after; nothing is mocked in `urls.ts`/`jobs.ts`/`queue.ts`. Link
claims are per database, so a fresh `openDb` forgets them too.
`classify.test.ts` queues through `filterLinks` + `submitJob` and classifies the
claimed row, settling a `duplicate` outcome with `mergeJob`, because the simhash
gate reads the `urls` table. `notifier.test.ts` asserts `buildText` returns `''`
when there is nothing to report — `buildText` has an early return for that,
preserve it.
