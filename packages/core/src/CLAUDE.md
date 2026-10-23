# Core: the classifier and its store

Core never imports the fetcher. It takes `JobFacts` from any source — the
fetcher, the extension — and applies every policy itself. A new fact goes into
`types.ts` and the API's zod contract; a new rule goes into `classify.ts`.

## Classification order

The worker in [queue.ts](./queue.ts): `claimNextJob` → `classifyJob`
([classify.ts](./classify.ts)) → `completeJob`, or `mergeJob` when the simhash
matched a job on record. The gates run in this order:

bot-blocked → empty page → keywords → work type → location → handler skip reason → blacklist → simhash merge → stop-word → language → `classifyJobLanguageReq` → `classifyJobPage` → age → `classifyIsRemote` → `classifyJobRelevance` → `classifyJobEligibility` → `classifyJobSalary` → geo hold-back.

The order and the drop events are the ones the old scraper ran; only the phase
boundary moved. The fingerprint itself is taken before the first check (Storage / dedup below).

**The worker runs `CLASSIFY_WORKERS` loops, 5 by default.** At 3, a fetch run's postings waited in the queue behind the model. In the 2026-10-02 run, 37 postings were dropped for missing keywords, a check made before any model call, yet they waited 347 s on average and 969 s at most between submission and verdict. Re-check with `sqlite3 -readonly data/postingwatch.db "SELECT COUNT(*), AVG(classified_at - created_at) / 1000, MAX(classified_at - created_at) / 1000 FROM jobs WHERE reason = 'no-keywords' AND datetime(created_at / 1000, 'unixepoch') BETWEEN '2026-10-02 07:06' AND '2026-10-02 07:15'"`.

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

`classifyIsRemote` reads facts off the merged answer — `{isRemote, hiringScope, locations}` — and [remote-scope.ts](./remote-scope.ts) scores them, the same facts/policy split as relevance:

- **`isRemote: false`** (in-person attendance required after hire) → ordinary drop, unless `isInPersonAccepted` (`location/location.ts`): the settings take hybrid or on-site and either the board lists only those or the posting's place is allowed. The pre-screen's isRemote gate follows the same switch.
  A board's remote label no longer outranks the text. On 2026-10-20, 8 of 104 passed postings carried it over lines such as "three days a week in the office". Only regular in-person work counts (office days, hybrid, a relocation requirement, living near an office, on-site duties); retreats, offsites, conferences, onboarding and occasional travel keep a role remote, because a lost valid posting costs more than a passed one. Under that rule the pre-screen made 31 isRemote drops over 390 cases, one wrong: a role silent on work arrangement with a Mexico City hub (`pnpm --filter @postingwatch/llm-bench probe-prescreen`, 2026-10-20).
- **The model reads the board's fields** (`posting-input.ts`): title, company and work type as `JOB BOARD LISTING` lines ahead of the apply form and the posting, and no URL: URL country codes and slugs read as residence limits (jobleads `/at/`, 2026-10-20). Never the board's location: shown it, the model held 6 of 27 passed roles as geo, among them Reddit ("any country in which we have a physical presence") under a board field of "USA". Only the text limits where an applicant may live. The pre-screen still reads the posting and form alone, as its thresholds were measured.
- **Only regular in-person work makes a role not remote** (Alex, 2026-10-20: never drop a valid job): office days, a hybrid label, relocation, living near an office, on-site duties. Offsites, retreats, conferences, onboarding and occasional travel keep it remote, and so does an office rule only for hires near an office. Same wording in `MERGED_PROMPT` FACT 2 and the pre-screen's isRemote.
- **`geoOk: false`** — the employer hires only in places out of reach (fewer than
  `REMOTE_SCOPE_MIN_LOCATIONS` named places, none of them in `ALLOWED_LOCATIONS`,
  not advertised worldwide). **Not a drop:** the job is withheld from email and
  Telegram and logged as `scraperGeoRestricted`, which the dashboard shows under
  its own "Geo" filter with a badge naming the places. Applied last, so that
  bucket holds only jobs that were otherwise a match.
- A posting stating no geography at all passes (fail-open) — silence is not a
  restriction.
- **Global-hiring signals are the model's to read** (Alex, 2026-10-03). FACT 3 of `MERGED_PROMPT` ranks a hire-anywhere claim above a location line, since a board's field often cannot say worldwide, tells a "Work From Anywhere" perk from where the applicant may live, and reads "we cannot consider applicants outside the UK" as a restriction. The regexes that overrode or pre-empted the model (`hasGlobalHiringClaim`, `isWorldwideRegion`'s borderless phrases, `hasOutsideExclusion`) missed wordings and every language but English; their cases are bench cases in `merged-cases.json`. On z-ai/glm-5.3-flashx over 43 cases the old order missed 2 of 86 runs (a one-country location line beside "we hire anywhere"); this one missed none of 258, bar one unparseable answer.
- **A region is not one place.** [location/regions.ts](./location/regions.ts)
  maps the region names postings hire by (EMEA, Europe, CEE, CIS, LatAm, APAC, EU,
  Nordics, DACH…) to their member countries; a region that COVERS an
  `ALLOWED_LOCATIONS` entry passes on its own ("Remote — EMEA" from Tbilisi),
  and one that doesn't (LatAm, APAC) counts as a single place toward the
  breadth threshold. The sets follow **recruiting** usage, not UN M49 — M49 files
  Georgia, Armenia, Azerbaijan, Turkey and Cyprus under Western Asia, so an
  off-the-shelf continent dataset answers the wrong question here. That's why the
  map is hand-written; the transcontinental members are listed explicitly.

Bench: `pnpm --filter @postingwatch/llm-bench eval:merged` scores both halves, with every other fact, against `fixtures/merged-cases.json`, reading `MERGED_PROMPT` itself.

## The relevance gate sorts by the applicant's own areas

`classifyJobRelevance` reads `{area, workSplit}` off the merged answer and [relevance-score.ts](./relevance-score.ts) scores them: `area` must be one of `RELEVANT_AREAS`, and when the model answered a `workSplit`, the relevant areas must hold `MIN_RELEVANT_SHARE` of its points. Nothing else is judged in code.

- **The taxonomy is data** — `AREAS`, a `label: what belongs to it` line each, parsed by [area-lines.ts](./area-lines.ts) — because the onboarding being planned (2026-10-09) generates a prompt per applicant, and a sales or management search needs the same gate. Until then the code hardcoded `FRONTEND_AREAS`, a JS-versus-other backend split, a backend-tilt regex and an Angular override, and the prompt asked for `mainBackendLang`, `mainFrontendFw` and `cloudHeavy` to feed them. Those rules are the default taxonomy's frontend, backend, devops and fullstack lines now, which a user rewrites in Settings → Role areas.
- `buildMergedPrompt()` builds `{{areas}}`, `{{areaDefinitions}}` and `{{areaShares}}` from that one setting, so the enum in the JSON shape, FACT 4 and the workSplit shape cannot name an area the gate does not know. Line order is the priority FACT 4 gives ("first match wins"); `other` is appended and is never relevant.
- Empty `RELEVANT_AREAS` turns the gate off. A relevant label the areas no longer name matches nothing, so the Settings form offers only the current labels and flags a stale one.
- `workSplit` is read as a share of the points the model handed out, not as raw points: answers do not always sum to 100.

## The model: one OpenAI-compatible call per job

[llm.ts](./llm.ts) sends every model call as a plain `fetch` to `OPENROUTER_URL` (`POST …/v1/chat/completions`, Bearer `OPENROUTER_API_KEY`, model `OPENROUTER_PAID_MODEL`, JSON mode). OpenRouter is the default, and any OpenAI-compatible API works by pointing `OPENROUTER_URL` at it. There is no other route: the local llm-queue/Ollama route, its six per-gate prompts and the free-model rotation were removed on 2026-10-04, because local models needed a prompt per gate and still fell short (Alex).

- **One prompt per job.** `MERGED_PROMPT` asks every gate's facts at once; [merged-prompt.ts](./merged-prompt.ts) only fills its `{{langs}}`/`{{minMonthly}}`/`{{minAnnual}}`/`{{minHourly}}` placeholders and the three `AREAS` builds (`{{}}`, not `${}`, so nothing downstream tries to expand them). The prompt ships in [default-merged-prompt.ts](./default-merged-prompt.ts), and the setting replaces it. Bench an edit with `pnpm --filter @postingwatch/llm-bench eval:merged`, which reads the same value and defaults to `OPENROUTER_PAID_MODEL`, so it measures what production sends. 2026-10-09, after FACT 4 moved to the `AREAS` placeholders, on z-ai/glm-5.3-flashx: 99% on 43 cases, 42 perfect; the one miss (Maple Thistle GTM, relevance) answered fullstack at a 70 share on three re-asks, a single-run flip. The prompt before that change scored 100% the same morning.
- **Model price vs verdicts, 2026-10-14** (210 stored postings replayed through the real gates, developer/jobbot-luna-bench-research): per 1,000 postings glm-5.3-flashx $2.53, glm-5.3-flash $1.13, gpt-6-luna $0.36, mimo-v2.6-flash $0.30. Of 27 kept postings, glm-5.3-flash dropped 3 and luna 5, because luna splits fullstack roles into frontend + backend in `workSplit` and they fall under `MIN_RELEVANT_SHARE`. Every cheaper model misses more geo limits. flashx re-run matched its own stored verdicts on 87%, the noise floor for any such comparison.
- **deepseek/deepseek-v4.1-flash-1017 vs glm-5.3-flashx, 2026-10-23** (`eval:merged`, one trial, the 43 merged cases + first 14 form cases, after 394b05a): both 54/57 cases, 3 field misses each, sharing juniper-bison (isRelevant). DeepSeek let two onsite/relocation roles through, flashx called one hybrid role remote and dropped the negation case. Cost $0.078 vs $0.143, ~12 s vs ~13 s per call. The other 114 cases are not run yet.
- **Where a fact sits matters as much as its wording.** A model of this size weights the start and the end of the prompt most. FACT 8 (workSplit) first written inside FACT 4 answered its own question and broke two unrelated gates, the Qcells geo case 8/8 → 0/8 and the CACI relevance case 8/8 → 2/8; moved to the tail, its field last in the JSON shape and half as long, both came back to 8/8. Add a fact at the END, keep it short, and re-bench the whole fixture rather than one case. The tail is finite: restating the opening "report FACTS, do not judge" line after FACT 8 measured worse three ways (95.8% → 93.9-95.1%, Qcells 16/16 → 8/16), because the added text displaced FACT 8 and FACT 3 from the position earning their accuracy.
- **A blank `MERGED_PROMPT` turns every model gate off**: each answers its keep-the-job default without a call. Salary and the language requirement also need their own switch (`MIN_MONTHLY_SALARY_USD` > 0, `CHECK_LANGUAGE_REQUIREMENTS`). A fact the answer leaves out keeps the job, except relevance: no `area` scores as not relevant.
- **One call per job, not per gate.** `classifyJob` ([classify.ts](./classify.ts)) runs under `withJobFacts()`, an `AsyncLocalStorage` scope holding one memoized promise: the first gate to run issues the call and the others read fields off it, so the gates keep their signatures and drop order. `classifyLocationCountry` is a separate short call, made only when the gazetteer cannot place a location and `EXCLUDED_LOCATIONS` names a country.
- **Nothing retries inside a call.** A 429, a 5xx or a timeout is an unanswered try like any other, and the worker asks again after `LLM_RETRY_MS`. The in-call 429 retry the free tier needed never fired on the paid model: no 429 in 807 merged calls over 25 API logs (2026-10-04). Re-check with `grep -h 'failed (.* 429:' data/api-*.log | wc -l`.
- **A gate needs the model and none is set: the queue holds.** Before classifying a claimed job the worker checks `llmInUse()` (`MERGED_PROMPT` set, or `EXCLUDED_LOCATIONS` with `LOCATION_LLM_FALLBACK`), then `getLlmConn()`, which throws without `OPENROUTER_API_KEY` or `OPENROUTER_PAID_MODEL`. The job goes back to pending and the worker waits `LLM_RETRY_MS`. With every gate off no model is needed, which keeps the structure-only e2e run green.

**A parsed answer is not automatically an answer.** Models sometimes return a well-formed but EMPTY `{}`. `JSON.parse` accepts it, every field reads `undefined`, and `isRemote: undefined` scores as "not remote", which DROPPED the job instead of failing open. `hasMergedFacts()` rejects a response carrying none of `MERGED_FIELDS`, and `classifyIsRemote` rejects one with no `isRemote`; both map to `null`. `classify()`'s `build` callback may return `null` to say so. Roughly 7% of gpt-oss-120b calls came back factless in benching, so this is not a rare path.

**No answer is not a verdict.** A merged call that fails is `null` to every gate at once, so the isJob gate throws `NoModelAnswerError` and the worker tries the job again, `LLM_RETRY_MS` apart, instead of dropping it or passing it unread. Read as `isJob=false`, those nulls were 18 of 54 `isJob=false` drops on 2026-09-27/28, all 120 s timeouts of `z-ai/glm-5.3-flash`, real postings among them. Re-check with `grep -h 'classifyMerged failed' data/api-*.log | wc -l`.

**The model is down after two jobs in a row, not two calls.** A refusal (an unknown model name, a rejected key, no credit, no key or model set) counts at the first job: on 2026-09-28 a mistyped model name failed every call, yet only one posting reached the model in a whole run, so a rule of two never fired. The next fetch run to declare itself active (`/api/fetch/state`) is the go-ahead, so there is no resume button (Alex's call). A run started from a terminal is not stopped, since the API does not own it; its postings wait in the queue.

**Running out of credit is a refusal, and the desktop hears it once.** A `402`, or a body naming it (OpenRouter sends some as a 200, OpenAI's quota error is a 429), raises a desktop notification ([notifier.tsx](./notifier.tsx) `notifyDesktop`), and the refusal stops the run at the first job. The notification re-arms after the next answer, so five workers failing together raise one.

Only a run launched after the outage began is the go-ahead, and its report says when (`startedAt`). The run the outage stops declares itself active as it starts, and in 1 e2e run of 4 on 2026-09-29 that report reached the API after the refusal, so the held posting was asked again. The Run button hands its child the press time in `POSTINGWATCH_RUN_STARTED_AT`: the fetcher's own process starts 0.25 s later on an idle machine (2026-09-29), time enough for an outage that stops it. A run from a terminal reports its own process start.

**One API per store.** The model's streak and the link claims live in the API's memory, and its start re-queues whatever a dead process left mid-classification, so a second API on the store would take the first one's jobs in flight and split its counts (on 2026-09-28 two did, and neither stopped the run). `claimStore` ([store-lock.ts](./store-lock.ts)) takes `data/api.lock` before anything touches the store; a second API exits naming the first one's pid. The lock is SQLite's exclusive locking mode, an OS file lock, rather than a pid file: the OS lets go of it however the process ends, `kill -9` included, so nothing goes stale and no reused pid can hold it.

## A decision model pre-screens before the main model

[prescreen.ts](./prescreen.ts) asks `PRESCREEN_MODEL` (typesafe/jev-1.14 through OpenRouter's Decisions API, `POST …/alpha/decisions`) five yes/no questions about the posting before the first main-model call, and drops the posting when P(yes) crosses `PRESCREEN_DROP`; everything else, a failed call included, goes to the main model as before. It exists for speed and cost: 0.35 s and $0.00015 a posting against about 20 s and $0.0036 for glm-5.3-flashx, and it skips 45-49% of the main-model calls (seeds 1 and 2 of the probe, 2026-10-18, after the wording below was tuned).

- **The thresholds are measured, not round.** 2026-10-18, 321 postings (the 102 merged-bench fixtures plus a seeded store sample labelled by the main model's own verdicts): the lowest real remote job scored 0.25 and the highest onsite 0.35, so isRemote drops under 0.15; the highest unrestricted posting scored 0.51 on gov, 0.05 on language and 0.09 on salary, so those drop over 0.80; isJob drops under 0.10 and loses one real posting in 162, a page that opens with three paragraphs of company blurb at 0.05, which no threshold separates. Every other disagreement read by hand was the main model's error: careers and company list pages it had called a job, and postings with hybrid perks it had called remote. Occasional meetups and quarterly in-person weeks were counted as errors then; since 2026-10-20 they are remote.
- **A wrong drop is a lost job, so every rule fails open.** A transport error, a non-2xx, a malformed body or a timeout (15 s of its own, not `LLM_TIMEOUT_MS`) returns null and the main model decides. A 401, 402 or 404 means the key, the credit or the endpoint is missing (a custom `OPENROUTER_URL` that is not OpenRouter), so the pre-screen switches itself off until restart and logs once; a 400 is one posting's body and the next is asked. It never reports to model-health: its outage must not hold the queue the way the main model's does.
- **A gate the main model cannot drop on is not asked to drop either.** `getPrescreenGates` in classify.ts mirrors the off conditions: a source-confirmed work type disables isRemote, `CHECK_LANGUAGE_REQUIREMENTS` off or no `ALLOWED_LANGUAGES` disables the language question, `MIN_MONTHLY_SALARY_USD` 0 disables salary. isJob and gov eligibility have no switch.
- **The questions' wording is the `PRESCREEN_PROMPT` setting, defaulting to [prescreen-prompt.ts](./prescreen-prompt.ts), one `# field` section per question with `YES:` and `NO:` lines.** They carry the merged prompt's FACT text on purpose, as a copy, and three of them say more. Concrete phrases moved the language drops from 26/40 to 37/40, exchange rates in the salary question caught the AUD and PHP figures it had missed (7/19 to 11-13/19), and one sentence allowing company paragraphs before the role lifted the lost posting from 0.05 to 0.12-0.14; a reworded gov question added a false alarm and was dropped (2026-10-18, five probe runs). [prescreen-prompt.ts](./prescreen-prompt.ts) is tuned apart from `MERGED_PROMPT`, because a decision model weights concrete phrases over rules, and a change to one must not move the other's bench. Bench an edit with `pnpm --filter @postingwatch/llm-bench probe-prescreen` (`--questions file.json` or `--prompt file.txt` tries a variant without editing the repo, `--seed` picks the store sample); the drop reason `prescreen:<field>` keeps these drops apart from the main model's in the store.
- **The e2e stand-in model answers every path**, so the harness sets `PRESCREEN_MODEL=''`; a decisions request there would be counted as a posting.

## The apply form reaches the model ahead of the posting

Many employers say who may apply only in their apply form, and `JobFacts.applyQuestions` carries it from the vendor (fetcher: `packages/fetcher/src/ats/CLAUDE.md`). [apply-questions.ts](./apply-questions.ts) builds the model's input; findings and the eval data are in `developer/jobbot-apply-questions-research/`.

- **The form goes first.** `classify()` cuts the input at `LLM_MAX_PAGE_CHARS` from the end, so a form after a long posting would be the part cut. The block is capped at 2,500 chars, and a question too long to fit is skipped, not stopped at: a short "Which country will you be working from?" after three long skill pickers was lost when it stopped.
- **`APPLY_FORM_LIMITS` holds what real forms need** (2026-10-15): 1 of 179 remote postings' forms asked over 25 questions, with its eligibility question first; the longest of 4,252 labels is 3,063 chars (a consent text); the largest picker has ~250 options.
- **The language screen, simhash, keyword checks and `RELEVANCE_MIN_CHARS` read the posting alone.** An English form on a German posting outweighs it by length; `classify.test.ts` pins the language half.
- **FACT 3 reads a form question that names a place as rule 1, and FACT 5 counts only citizenship or clearance questions.** Without the FACT 5 sentence the model read "Are you authorized to work in the U.S.?" as `requiresGovEligibility` in 50 of 114 runs, which drops a job that belongs in geo.
- Bench: `EVAL_FIXTURES=merged-form-cases.json pnpm --filter @postingwatch/llm-bench eval:merged`, 59 Greenhouse/Ashby postings with their forms, labelled by hand. 2026-10-15 on z-ai/glm-5.3-flashx, parsed answers: restricted jobs to geo 31/68 without the form, 133/136 with it; open jobs stayed reachable 64/65; `requiresGovEligibility` right in every parsed run. The misses left are GitLab UK ("Is the United Kingdom your current country of residence?", 2 of 4) and Thumbtack, whose three named places pass only by `REMOTE_SCOPE_MIN_LOCATIONS`. The 43 older cases scored the same with and without the change (223-226/228 per run). A worked example of a yes/no residence question in FACT 3 did not lift GitLab UK over 6 runs, so it was left out.

## Settings: one file, one order of precedence

Configuration is **`settings.jsonc`**, and an explicit `VAR=x` on the command
line wins over it. The snapshot that enforces that is taken in
[config.ts](./config.ts) before the file is read — a test and a scratch run
both rely on their environment beating whatever is on disk. There is no `.env`
since 2026-10-09: `dotenv` is gone, and the one file is a JSON object a form can write.

Every setting is one entry in [settings-registry.ts](./settings-registry.ts):
its file key, its default, the note the file shows beside it, and the parse
rule where its type's is not enough (a blank address means the default, a
blank list is empty, a notifier toggle left unset follows its credentials).
`config.ts` builds its object from the registry's reading of the environment
and reads nothing else from `process.env` bar the two test stand-ins
`TELEGRAM_API_BASE` and `GOOGLE_SEARCH_URL` (`settings-coverage.test.ts`
fails on a third); `settings.ts` seeds the file and renders the dashboard's view
from the same table. Until 2026-10-09 each key was named in five tables kept in
step by hand, and the mapping carried a misspelling through. The API writes the file at start when it is missing
(`ensureSettingsFile`, after the store lock), seeded from the shell and the
defaults with a note beside each key; a save writes the keys it carries. A key
added later reads its default until the next save writes it in.
It is gitignored — it holds the API key, the bot token and the SMTP password —
and written `0600`, the temp file included.

Five things about the write are load-bearing:

- **`MERGED_PROMPT`, `JOB_SITES` and `AREAS` are stored as arrays of lines**,
  joined with `\n` on read and split again on write (`MULTILINE_KEYS`). JSONC
  has no multi-line string — a backtick is a parse error, not a template
  literal — so the alternative is one escaped run the length of the prompt,
  which nobody can read or edit in place. Every other array is a list and joins
  on `,`. A single-line value stays a plain string.
- **JSONC, edited through `jsonc-parser`'s `modify`, not re-serialized.**
  Comments and any key added by hand survive an edit.
- **A path or address is stored as written** (the view reads the registry's
  parse of the environment, not `config`, whose paths are resolved), never as
  the absolute default it resolves to, or the first save would pin that default
  into the file. An address entry is `blankIsDefault`, so a blank saved from
  the form is the default.
- **A write is a rename over a temp file**, because that file is the only copy
  of three secrets and a torn write loses them.
- **The file is never read back to apply a change.** `writeSettings` puts the
  submitted values straight into `process.env` and calls `rebuildConfig()`,
  which re-reads the environment into the object every module already imported.
  Reading the file instead would reintroduce the precedence bug above. A save
  deliberately beats a key set in the shell: the e2e suite starts an API under
  a quiet `JOB_SITES` and then saves the list a test wants the next run to walk.

**A hand edit counts without a restart.** `reloadSettings()` reads the file
again before a fetch run starts and before `GET /api/settings` answers. A run
takes its settings from the API's environment, which it counts as set in the
shell, so without the reload it walked the list the API started with; and a form
seeded from that copy wrote it back over the edit on save. The reload never
touches a key set in the shell (`reloadSettingsFile` in config.ts), a key the
file drops falls back to its default, and a file that does not parse is skipped
with a warning. What it cannot catch is a hand edit made while the Settings page
is open, which that page's save still overwrites. Five keys are read once at
start, and their notes say so: `API_HOST`, `DASHBOARD_PORT`, `DATA_DIR`,
`CLASSIFY_WORKERS`, `PORTLESS`.

A change reaches a running worker because nothing captures `config` at import time — every read is `config.x` at call time, the model's key and name included.

### The job sites

`JOB_SITES` is the list the fetcher walks, a URL per line, stored as an array of lines like `MERGED_PROMPT` and joined on `\n`: a URL may hold a comma.

- **A comment is a line of the value, not a JSONC comment.** `modify` replaces a key's whole value, keeping the comments around the key and dropping any inside it, so a `//` line survives a save only as data. [job-site-lines.ts](./job-site-lines.ts) holds `COMMENT_MARKER` and the line reader, and imports nothing, so the dashboard's Ctrl+/ bundles the same marker the fetcher skips.
- **A URL line holds the address and nothing else.** `new URL` takes a space in a path, so `https://a/jobs // note`, the old `sites.jsonc` habit, would be walked as one broken address. `isWebAddress` refuses whitespace and any scheme but http(s); the save names each bad line (five at most, then a count, since a pasted page would otherwise make a 1 MB 400), and the fetcher skips and logs one that a hand edit let through.
- **32,000 characters at most**, for `MERGED_PROMPT` too: a fetch run is handed both as environment variables, which Windows caps at 32,767 characters and Linux at 128 KB.
- **The default list is `DEFAULT_JOB_SITES`** in [default-job-sites.ts](./default-job-sites.ts): the boards `sites.jsonc` used to hold, notes and switched-off boards included. It is what an install without the key walks, and what a seeded file starts with.
- **Unset means real boards.** Anything that runs the fetcher on scratch settings sets `JOB_SITES` itself: the e2e harness blanks it and hands each run its own list.
- **The catalog is the same boards for any search.** The default list has React and Frontend in its URLs, so the setup wizard renders `JOB_SITE_CATALOG` in [job-site-catalog.ts](./job-site-catalog.ts) instead: each board once, with the scope it serves (`any`, `software`, `web-frontend`; a search of one scope also uses every wider one) and a URL template (`{{keyword}}` encoded for a query, `{{slug}}` for a path, `{{days}}` the age window where the board filters by days, rounded up to the board's own date menu: each `days` list was read off the board on 2026-10-09 (jaabz, Built In, findwork and remotefirstjobs from their HTML, whoishiring from its bundle, startup.jobs from its homepage, Indeed from third-party docs behind its wall), and Workable's API returned growing totals for 1, 2, 3, 4, 5, 7, 14 and 30, so it and levels.fyi take the count itself) rendered once per search keyword, since the keywords are job titles and a board is searched for each. The order is by postings passed over 14 days on the live store, best first, and the wizard lists them in it: on 2026-10-09 LinkedIn 394, Google 105, ATS 21, Welcome to the Jungle 17, Working Nomads 16, remotefrontendjobs 14, Built In and reactjobs 12, arc 11, Wellfound 10, findwork 9, nine boards 0. Indeed sits fourth on volume rather than its count of 1: the measured searches were the contractor-paperwork ones. Re-check with `sqlite3 -readonly data/postingwatch.db "select site, sum(status='passed') from jobs where created_at > (strftime('%s','now')-14*86400)*1000 group by site order by 2 desc"`. A board whose path is a category (nofluffjobs `/remote/frontend`, workatastartup `role_type=fe`) is fixed and scoped `web-frontend`. `GOOGLE_SEARCH_MATCH` (`search-match.ts`) says how the titles combine: `any` means one of the titles matches (the Google sweep ORs the spellings, the catalog lists a board with a placeholder once per title), `all` means every one does: one search holding every title (`"Senior" "Firmware"` on Google, one listing per board) and an ATS title must hold them all; euremotejobs types the first search either way, and the ATS poll still passes a title on `KEYWORDS` alone. `tests/job-site-catalog.test.ts` fails when the catalog's hosts and the default list's drift apart.
- **Google is listed once, with no placeholder.** The handler ignores the query and sweeps every keyword from one line, and a second line skips with a warning; before that, two lines ran identical sweeps in parallel (127 extra URLs in 25 runs, 2026-10-23). `tests/job-site-catalog.test.ts` pins it.
- **`draftSearchSettings` in [search-brief.ts](./search-brief.ts) is the wizard's model call**, three asks at once through the exported `askModel` (search terms, role areas, where and how), so they count toward no outage. One prompt for every field made glm-5.3-flashx reason past the cap on 7 of 31 drafts once the rules grew (2026-10-09); each part's prompt is short, and a part whose answer is still cut is asked once more with twice the room before the draft fails. The model is shown `DEFAULT_AREAS` as the worked example and answers one lenient object; what comes back is made valid here, not prompted for: area labels normalised and deduplicated, `other` dropped, relevant areas kept only where an area defines them, languages matched to `supportedLanguages()` and dropped otherwise, a figure of 30,000 or more read as yearly, and the search keyword falling back to the first wanted area. The merged prompt is never generated: it reads these settings through its placeholders. The call is capped at 8000 tokens because the cap counts a reasoning model's thinking: at 2000, glm-5.3-flashx spent 1467 on it and the answer stopped mid-areas, which jsonrepair closed into a draft with every later field defaulted (2026-10-09); `askModel` now fails a capped call whose `finish_reason` is `length` instead. Six persona reviews on 2026-10-09 (frontend, devops, sales, backend, firmware, gamedev; `developer/jobbot-onboarding-research/`) set the prompt's rules and the rest of the clean-up: an allowed place is split at its comma and a region is listed as its countries, because the gates match "Munich, Germany" to neither Munich nor Germany; an exclusion phrased relative to a place ("outside the US") is dropped; an answer naming no wanted area is refused; and every keyword counts only as a whole word in `utils.ts` (a plural, a version or a js spelling allowed), since as substrings "go", "sast" and "lever" sat inside "good", "disaster" and "leverage" and let every posting through the keyword gate; the third round's keyword bed (`developer/jobbot-onboarding-research/keyword-bed/`) measures a drafted list as the share of the last 14 days' store it passes, and the keyword rule now names the category words to leave out. A stop word that only repeats an unwanted area's label is dropped, since the area sorts those postings and the word sits in wanted titles too. cld3 reports Hebrew as `iw`, mapped in `language.ts`; Built In is searched uncategorised, since its software-engineering category hid analyst and security titles. A draft takes 30-60 s on glm-5.3-flashx (the slowest part), 100 s with a retry; one prompt took 35-55 s and the first short one 12-15 s. The second review round (ML, product manager, designer, iOS, QA, marketing) added: the ATS title screen matches a short title or keyword only as a whole word (`matchesSearchTitle`, `findKeywords`), the employer's country is no place, an industry limit goes in keywords rather than areas, and the home city's language is kept when hybrid work there is accepted.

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
| `sibling` | 1, however many listings it names | same site, company and `titleKey`, created 1-60 days earlier, with a parsed body; or a job whose text fingerprints alike, kept as its own row, from any site on any day (each names the other) |
| `newUrl` | 1 per relisting, 2 at most | a merge from the same `site` 3+ days after the job |
| `model` | 2 when it says ghost, 0 when real | the model's answer to [ghost-model.ts](./ghost-model.ts)'s question, asked once per press of the job page's button and replaced by the next press; never asked unprompted (about $0.0009 and 3.6 s a call, 18 of 20 labelled postings right on 2026-10-09, developer/jobbot-ghost-research) |

- A score of 2 is a ghost. Below it, a page too thin for the relevance gate is `unknown`. A status-only entry or a bot wall is always `unknown`.
- A LinkedIn "Reposted" label predicts a posting that stays up, not one that vanishes: of 636 sent LinkedIn postings looked at again in the month to 2026-10-09, 1 of 62 reposted ones had closed within 3 days against 90 of 574 others, and 11 of 14 checked live were long-open roles at real employers (LivePerson since August). It keeps weight 1. The generator headings (`template`) closed fast on 8 of 13.
- The second look: `listRecheckCandidates` names passed or geo jobs of a site 2 h to 3 days after posting, not looked at for 20 h and not yet found closed; the fetcher reads each LinkedIn guest page in the main browser at the end of a run ([recheck.ts](../../fetcher/src/recheck.ts), 60 a run, one tab, the guest session wiped per page, 2-3 s apart; a walled page is left for the next run and three in a row end the pass; plain HTTP met the guest wall on nearly every run of 2026-10-13/14) and `recordRecheck` dates the look and adds `closed`. Surveyed 2026-09-23: of 145 LinkedIn postings on record (the last three days' passed and geo, plus the blacklisted ones) 30 had closed, 12 of the 36 posted 24-48 h before. HexWorld 3427 and Hawksworth 2415 were among them.
- The blacklist is not a signal. Alex blacklists boards and agencies for posting ghosts, so their 115 rows on record are the labelled set the phrase lists were measured against. `intermediary` hit 42 of those rows and 78 of the 2,770 others, every one a board or an agency; 14 were passed or geo, all agencies. A blacklisted company is dropped by its own gate anyway.
- A sibling counts once, never alone. Until 2026-10-09 each earlier listing counted, because the roles listed twice before on record were agencies relisting one role (Hawksworth, Scoutit, Sourcebae, Accountingfly); a live check of all 31 sent postings flagged on siblings alone that month (developer/jobbot-ghost-research) found 15 distinct openings at one employer (Autodesk, Intuit, Walmart, Affirm, Xsolla; Sleek and Harza listing once per country), 4 relistings and 12 unsure, while 12 of 15 relistings under a new address and 7 of 12 agency postings checked were ghosts with none real. The earlier row needs a parsed body: Phenom career pages parsed as a JSON blob titled "Single Position", four of them at Infineon, and read as one role relisted.
- `rejudgeGhosts` at API start judges every stored ghost again from its stored signals, so a lowered weight clears what it no longer flags without losing a second look's `closed` or a merge's `newUrl`, which a fresh assessment would. On the 2026-10-09 store it clears 1,305 of 3,220 ghosts (31 of them sent).
- The evergreen list is narrow on purpose. On 2026-09-23 the broad phrases matched page chrome and boilerplate far more than ghosts ("always looking for" 22 postings, "talent pool/community" 31, "future opportunities" 17). The kept list hit 9 postings, and each said it was no live vacancy. Review new hits with `sqlite3 data/postingwatch.db "SELECT id, ghost_signals FROM jobs WHERE ghost_signals LIKE '%evergreen%'"`.
- A sibling must share the site, because most cross-site pairs were one posting reaching a second board days later. Circle had one Google copy, then eleven LinkedIn copies two days on.
- `newUrl` compares `site`, not the host, because the fetcher's LinkedIn rows arrive from `in.`, `se.` and `br.linkedin.com` under one site.
- A merge carries the merged row's signals into the job, all but `sibling`, which named the job itself. Otherwise a repost the extension marked would read as clear once merged into its original.
- `GHOST_AS_DROPPED` applies at read time through `shownStatusSql` in [jobs.ts](./jobs.ts). The list, the counts, the digest and the Telegram stream read a passed or geo ghost as dropped, and turning it off restores every row. A ghost it held back was never notified, so turning it off lets the next digest send it.
- A sibling names its earlier listings as data (`jobs`) as well as in its text, for the job page to link. v6 read them out of the stored text rather than assessing again, because a second look's `closed` and a merge's `newUrl` are stored nowhere else; on a copy of the live store (2026-09-25) it read all 125 sibling signals back.
- The API backfills rows with no verdict at start (`backfillGhosts`), and v5 nulls every verdict because the signals changed. On 2026-09-23 a copy of the live store held 2,972 rows: 307 ghost, 2,535 clear and 130 unknown; 167 ghosts were `stale` alone and 111 `intermediary` alone, and 17 passed or geo ghosts had more than `stale`. Re-check with `sqlite3 data/postingwatch.db "SELECT ghost, COUNT(*) FROM jobs GROUP BY ghost"`.
- A salary-law check is left out on purpose, because it needs a jurisdiction table and remote postings blur which law applies. "No named team" is left out because it fires on most postings. A company's posting volume is left out because Stripe, Twilio and ServiceNow list as many roles in three days as the boards do.

## Logging is NDJSON, but the dashboard reads the database

`data/api-<id>.log` and `data/fetch-<runId>.log` are **one JSON record per
line**, one file per API process and per fetch. They are for debugging now: the
dashboard reads runs and jobs from `data/postingwatch.db` through the API, and the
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

One SQLite file, `data/postingwatch.db` ([db.ts](./db.ts), better-sqlite3, WAL,
`PRAGMA user_version` 9). Only the one store in use is carried forward (Alex,
2026-10-03): a version-7 file has each stored `workType` turned into a
`workTypes` list, a version-8 file gains `list_pages`, and an older one is refused at open. Four tables:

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
- **`list_pages`** — the pages a fetch read as a listing rather than a posting (`url`, `read_at`). [urls.ts](./urls.ts) owns it; `filterLinks` skips a page read within `LIST_PAGE_RECHECK_DAYS` (3) and claims it again after, and `knownUrls` lists it in that window, because re-reads led only to postings already read (measured in [fetcher's CLAUDE.md](../../fetcher/src/CLAUDE.md)). Pruned with `urls`, never inside that window.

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
- At classification, before any check, the page's fingerprint is compared against every URL
  fingerprint (`findSimhashMatches`: a query, no cache; the job's own URLs
  are skipped so a requeued job never matches itself). A hit on a URL with a
  job is a `duplicate` outcome: `mergeJob` moves the URLs over and deletes the
  row. A hit on an imported URL (no job) is a drop, and the URL joins the job.
  Only a parsed description (200+ chars) is stored as a fingerprint, on the URL, whatever the verdict.
  The fingerprint is taken from the description's plain text (`markdownToText`),
  never the markdown: a board that numbers a 12-item list and one that bullets it
  would otherwise sit 24 bits apart on a short posting, past the threshold of 16.
- A posting the free checks drop (the ones before the merge: place, work type, skip reason, keywords, blacklist) keeps its fingerprint, with no model call. On 2026-10-05 the extension sent a posting on site in Dubai, and the fetcher then read it from LinkedIn's guest page, which shows no workplace type: with no fingerprint on record, that copy passed. A copy stating no work type or place is now screened with those of the nearest copy that states them.
- A copy merges only into one that got past the free checks. A copy a free check dropped from its own facts may be another listing of the same text, posted for another place or arrangement or reposted by a blacklisted agency, so a copy that passes is classified on its own and can still be sent (Alex, 2026-10-05). `isFreeCheckReason` tells those drops apart by their stored reason; `log-formats.test.ts` fails when a drop's reason moves.
- The other order keeps the first verdict: a guest-page copy classified before the extension's copy is sent on what it states, and the later on-site copy is dropped without demoting it (Alex, 2026-10-05). Both name each other as siblings, as every copy kept apart from a match does, so the sent job's page links the dropped one; the outcome names the twin, and the API sends the dashboards its row.
- A copy kept apart counts like any sibling (Alex, 2026-10-05), from any site and on any day, unlike the title rule's same site and 1-60 days. Since 2026-10-09 siblings weigh 1 together, so a copy reads as a likely ghost only with another signal: on the live check, same-day copies were one role listed per country (Sleek, Harza Group, Happy Money, Delta Capita).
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
