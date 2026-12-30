# Core: the classifier and its store

Core takes `JobFacts` from any source (the fetcher, the extension) and applies every policy itself; it never imports the fetcher. A posting enters through `submitJob`, waits in the `jobs` table, and a worker loop runs it through the gates in [classify.ts](./classify.ts): free checks on the page's own facts first, then one model call that answers every model gate at once. Verdicts land on the row, the digest notifies, and the dashboard reads the row. Settings, the model client, the ghost verdict, logging and the SQLite store all live here too.

| Concern | Where |
| --- | --- |
| the gates, in order | [classify.ts](./classify.ts) |
| the worker loops that claim and settle jobs | [queue.ts](./queue.ts), [model-health.ts](./model-health.ts) |
| the notification digest and its quiet window | [digest.ts](./digest.ts), [notifier.tsx](./notifier.tsx), [email-template.tsx](./email-template.tsx) |
| the model client and the per-job facts call | [llm.ts](./llm.ts), [merged-prompt.ts](./merged-prompt.ts), [default-merged-prompt.ts](./default-merged-prompt.ts) |
| the decision-model pre-screen | [prescreen.ts](./prescreen.ts), [prescreen-prompt.ts](./prescreen-prompt.ts) |
| the remote and relevance verdicts read off the facts | [remote-scope.ts](./remote-scope.ts), [relevance-score.ts](./relevance-score.ts), [area-lines.ts](./area-lines.ts) |
| the model's input text, with the apply form | [posting-input.ts](./posting-input.ts), [apply-questions.ts](./apply-questions.ts) |
| the title and company of a page no board handler knows | [job-names.ts](./job-names.ts) |
| the place screens | [location/](./location/CLAUDE.md) |
| what Block adds and Unblock removes on a job's page, read by the gates' own matchers | [block-readings.ts](./block-readings.ts) |
| the language screen | [language.ts](./language.ts) |
| settings: the registry, the schema, the file | [settings-registry.ts](./settings-registry.ts), [settings-schema.ts](./settings-schema.ts), [settings.ts](./settings.ts), [config.ts](./config.ts) |
| the job sites: default list, catalog, line reader, the wizard's draft | [default-job-sites.ts](./default-job-sites.ts), [job-site-catalog.ts](./job-site-catalog.ts), [job-site-lines.ts](./job-site-lines.ts), [search-brief.ts](./search-brief.ts), [search-match.ts](./search-match.ts) |
| the tested models and the default | [tested-models.ts](./tested-models.ts) |
| the ghost verdict | [ghost.ts](./ghost.ts), [ghost-model.ts](./ghost-model.ts) |
| logging: the sink and the event table | [debug.ts](./debug.ts), [log-formats.ts](./log-formats.ts) |
| the store: schema, intake, addresses, fingerprints, boards | [db.ts](./db.ts), [jobs.ts](./jobs.ts), [urls.ts](./urls.ts), [url.ts](./url.ts), [simhash.ts](./simhash.ts), [ats-boards.ts](./ats-boards.ts) |
| the one-API-per-store lock and backups | [store-lock.ts](./store-lock.ts), [backup.ts](./backup.ts) |
| the fact types every package shares | [types.ts](./types.ts), [types/](./types/) |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| add a setting | a key in `settings` in [settings-schema.ts](./settings-schema.ts), its entry in `SETTINGS` in [settings-registry.ts](./settings-registry.ts) (env name, default, note), the field `config.ts` builds from it | `pnpm vitest run packages/core/tests/settings` |
| add a gate, or move one in the ladder | `classifyListing` in [classify.ts](./classify.ts); its drop as a `dropEntry` or `simpleDrop` in [log-formats.ts](./log-formats.ts); a drop placed before the simhash merge also joins `isFreeCheckReason` there | `pnpm vitest run packages/core/tests/classify packages/core/tests/log-formats` |
| add a fact to `JobFacts` | `JobFacts` in [types.ts](./types.ts) and `jobFacts` in [../../api/src/contract.ts](../../api/src/contract.ts); `assertSameShape` fails typecheck while they differ | `pnpm typecheck` |
| change the merged prompt | `DEFAULT_MERGED_PROMPT` in [default-merged-prompt.ts](./default-merged-prompt.ts); a new answer field also goes in `MERGED_FIELDS` in [merged-prompt.ts](./merged-prompt.ts) | `pnpm --filter @postingwatch/llm-bench eval:merged` |
| change what a generic page sends the model | `pickPostingInput` in [posting-input.ts](./posting-input.ts), [job-names.ts](./job-names.ts) | `pnpm --filter @postingwatch/llm-bench probe-generic` |
| change a pre-screen question or threshold | `DEFAULT_PRESCREEN_QUESTIONS` in [prescreen-prompt.ts](./prescreen-prompt.ts); `PRESCREEN_DROP` in [prescreen.ts](./prescreen.ts) | `pnpm --filter @postingwatch/llm-bench probe-prescreen` (`--questions file.json` or `--prompt file.txt` tries a variant without editing the repo, `--seed` picks the store sample) |
| change the default model | `DEFAULT_PAID_MODEL` and `TESTED_MODELS` in [tested-models.ts](./tested-models.ts) | `pnpm --filter @postingwatch/llm-bench eval:merged` |
| add a board | its URL in `DEFAULT_JOB_SITES` in [default-job-sites.ts](./default-job-sites.ts) and its entry in `JOB_SITE_CATALOG` in [job-site-catalog.ts](./job-site-catalog.ts) | `pnpm vitest run packages/core/tests/job-site-catalog` |
| change the default role taxonomy | `DEFAULT_AREAS` in [area-lines.ts](./area-lines.ts) | `pnpm vitest run packages/core/tests/area-lines packages/core/tests/merged-prompt` |
| change a ghost signal's weight or phrase list | `WEIGHT`, `EVERGREEN` and the other lists in [ghost.ts](./ghost.ts); `rejudgeGhosts` re-judges stored rows at the next API start | `pnpm vitest run packages/core/tests/ghost` |
| add a store column or table | `SCHEMA` and `SCHEMA_VERSION` in [db.ts](./db.ts), a step in `migrate` for a file at the old version | `pnpm vitest run packages/core/tests` |
| change the notification text | `buildText` and `sendEntryTelegram` in [notifier.tsx](./notifier.tsx), the email in [email-template.tsx](./email-template.tsx) | `pnpm vitest run packages/core/tests/notifier` |
| add a structured log event | an `entry(...)` in [log-formats.ts](./log-formats.ts), never a bare string | `pnpm vitest run packages/core/tests/log-formats` |
| change what the setup wizard drafts | the prompts and the clean-up in `draftSearchSettings`, [search-brief.ts](./search-brief.ts) | `pnpm vitest run packages/core/tests/search-brief` |

The bench package is [../../../scripts/llm-bench](../../../scripts/llm-bench): `eval:merged` reads the configured `MERGED_PROMPT` and `OPENROUTER_PAID_MODEL`, so it measures what production sends; `EVAL_FIXTURES=merged-form-cases.json` picks one fixture file.

## The gates, in order

The worker in [queue.ts](./queue.ts) runs `claimNextJob`, then `classifyJob`, then `completeJob`, or `mergeJob` when the fingerprint matched a job on record. The order in `classify.ts`:

bot wall, empty page, keywords, work type, excluded place, allowed place, handler skip reason, simhash merge, language, the job names call (a generic page, or a posting its source left untitled), blacklisted company, stop-word, pre-screen, `classifyJobLanguageReq`, `classifyJobPage` (isJob), age, `classifyIsRemote`, `classifyJobRelevance`, `classifyJobEligibility`, `classifyJobSalary`, geo hold-back.

- The fingerprint is taken before the first check, so a posting the free checks drop still names its later copies (Storage below).
- Everything up to the simhash merge is a free check: no model call. `isFreeCheckReason` in `log-formats.ts` names those drops by their stored reason, and `log-formats.test.ts` fails when one moves.
- The geo verdict is applied last, so the geo bucket holds only jobs that were otherwise a match.
- `requiresGovEligibility` is a document the applicant must hold: citizenship or nationality, a specific visa, a clearance, export-control eligibility, or US work authorization; where the applicant may live, the US included, is FACT 3, because the eligibility drop runs before the geo hold-back and loses the job. With `"must reside in <Country>"` in FACT 5, 45 of 95 main-model gov drops and 30 of 331 pre-screen ones were residence limits or nothing (hand-read 2026-11-15). A replay of the same rows on glm-5.3-flashx dropped 30 of the 45 wrong ones before the rewrite and 5 after, keeping 43 then 46 of 47 right ones, and the pre-screen's geo drops went from 31 of 34 to 2.
- `CLASSIFY_WORKERS` loops run at once, 5 by default. At 3, postings a free check would drop waited 347 s on average and 969 s at most behind the model (measured 2026-10-02 on 37 such postings). Re-check on a store with `sqlite3 -readonly data/postingwatch.db "SELECT COUNT(*), AVG(classified_at - created_at) / 1000, MAX(classified_at - created_at) / 1000 FROM jobs WHERE reason = 'no-keywords'"`.

## The digest

[digest.ts](./digest.ts): every submission and every settled job restarts a quiet window (`NOTIFY_DEBOUNCE_MS`, 60 s). When it elapses with the queue empty, every passed-but-unnotified job goes out as one `sendNotification`, with the auth and bot walls of the fetch runs finished since the last one.

- A submission restarts the window whatever its verdict. The extension re-submits every posting scrolled past, and a `known` answer queues nothing and settles nothing, so counting only settles let the digest fire mid-session.
- A failed delivery leaves everything unmarked and retries in five minutes (`RETRY_MS`). `TELEGRAM_STREAM_ENTRIES` sends each passing job as it settles instead.
- A declared fetch run holds the digest. The fetcher is a separate process, so an empty queue says nothing about whether it is still working: a captcha wait is a minute of silence the digest read as the end of the session. `POST /api/fetch/state` marks a run in flight (`markFetchActive`) and `markFetchIdle` ends it, carrying that run's walls into the digest. `FETCH_ACTIVE_TTL_MS` (15 min) is the backstop for a fetcher that dies unreported; `tests/e2e/notifications.test.ts` covers both.
- `notified_at` is set only after `sendNotification` returns, so a crash mid-send resends rather than loses.
- `TELEGRAM_ENABLED` and `EMAIL_ENABLED` left unset follow their credentials, so a file written before the toggles existed keeps notifying. Every path that sends reads `isTelegramEnabled()` / `isEmailEnabled()` in [notifier.tsx](./notifier.tsx), the digest's streaming check included, so switching a channel off in one place turns off every path on it.

## The model call

[llm.ts](./llm.ts) sends every call as a plain `fetch` to `OPENROUTER_URL` (`POST .../v1/chat/completions`, Bearer `OPENROUTER_API_KEY`, model `OPENROUTER_PAID_MODEL`, JSON mode). OpenRouter is the default; any OpenAI-compatible API works by pointing `OPENROUTER_URL` at it. There is no local-model route and no per-gate prompt: local models needed a prompt per gate and still fell short.

- One call per job, not per gate. `classifyJob` runs under `withJobFacts()`, an `AsyncLocalStorage` scope holding one memoized promise: the first gate to run issues the call and the others read fields off it, so the gates keep their signatures and drop order. `classifyLocationCountry` is a separate short call, made only when the gazetteer cannot place a location and `EXCLUDED_LOCATIONS` names a country (`LOCATION_LLM_FALLBACK`).
- `MERGED_PROMPT` asks every gate's facts at once. [merged-prompt.ts](./merged-prompt.ts) fills its `{{langs}}`, `{{minMonthly}}`, `{{minAnnual}}`, `{{minHourly}}` placeholders and the three `AREAS` builds; the braces are `{{}}`, not `${}`, so nothing downstream tries to expand them. The default ships in [default-merged-prompt.ts](./default-merged-prompt.ts) and the setting replaces it.
- A blank `MERGED_PROMPT` turns every model gate off: each answers its keep-the-job default without a call. Salary and the language requirement also need their own switch (`MIN_MONTHLY_SALARY_USD` > 0, `CHECK_LANGUAGE_REQUIREMENTS`). A fact the answer leaves out keeps the job, except relevance: no `area` scores as not relevant.
- Where a fact sits in the prompt counts as much as its wording. A model of this size weights the start and the end most: FACT 8 (workSplit) first written inside FACT 4 broke two unrelated gates (a geo case 8/8 to 0/8, a relevance case 8/8 to 2/8); moved to the tail, its field last in the JSON shape and half as long, both came back to 8/8. Restating the opening "report FACTS, do not judge" line after FACT 8 measured worse three ways, because it displaced FACT 8 and FACT 3 from the position earning their accuracy. Add a fact at the end, keep it short, and re-bench the whole fixture, not one case.
- A parsed answer is not automatically an answer. Models sometimes return a well-formed but empty `{}`; every field then reads `undefined`, and `isRemote: undefined` scored as "not remote" and dropped the job. `hasMergedFacts()` rejects a response carrying none of `MERGED_FIELDS`, and `classifyIsRemote` rejects one with no `isRemote`; both map to `null`. About 7% of one model's calls came back factless in benching, so this is not a rare path.
- No answer is not a verdict. A failed merged call is `null` to every gate at once, so the isJob gate throws `NoModelAnswerError` and the worker asks again `LLM_RETRY_MS` later, `MAX_UNANSWERED_TRIES` (3) times, instead of dropping the job or passing it unread. Read as `isJob=false`, such nulls were 18 of 54 isJob drops over two days, all 120 s timeouts, real postings among them. Re-check with `grep -h 'classifyMerged failed' data/api-*.log | wc -l`.
- Nothing retries inside a call. A 429, a 5xx or a timeout is an unanswered try like any other. Over 807 merged calls on a paid model no 429 arrived (2026-10-04); re-check with `grep -h 'failed (.* 429:' data/api-*.log | wc -l`.
- A gate needs the model and none is set: the queue holds. Before classifying a claimed job the worker checks `llmInUse()`, then `getLlmConn()`, which throws without `OPENROUTER_API_KEY` or `OPENROUTER_PAID_MODEL`; the job goes back to pending and the worker waits `LLM_RETRY_MS`. With every gate off no model is needed, which keeps the structure-only e2e run green.
- The model is down after `DOWN_AFTER_JOBS` (2) unanswered jobs in a row, not two calls, and at the first job the provider refuses outright (an unknown model name, a rejected key, no credit). A mistyped model name once failed every call while only one posting reached the model in a whole run, so a rule of two never fired. The next fetch run to declare itself active (`/api/fetch/state`) is the go-ahead; there is no resume button. Only a run launched after the outage began counts, read from its `startedAt`: the Run button hands its child the press time in `POSTINGWATCH_RUN_STARTED_AT`, and a run from a terminal reports its own process start.
- Running out of credit is a refusal, and the desktop hears it once. A `402`, or a body naming it (OpenRouter sends some as a 200, OpenAI's quota error is a 429), raises `notifyDesktop` in [notifier.tsx](./notifier.tsx) and stops the run at the first job. The notification re-arms after the next answer, so five workers failing together raise one.
- One API per store. The model's streak and the link claims live in the API's memory, and its start re-queues whatever a dead process left mid-classification, so a second API on the store would take the first one's jobs in flight and split its counts. `claimStore` ([store-lock.ts](./store-lock.ts)) takes `data/api.lock` before anything touches the store; a second API exits naming the first one's pid. The lock is SQLite's exclusive locking mode, an OS file lock, not a pid file: the OS lets go of it however the process ends, `kill -9` included, so nothing goes stale.

### Which model

| Model | Finding |
| --- | --- |
| `z-ai/glm-5.3-flashx` | the default: 99% on the 43 merged cases (2026-10-09); a re-run matches its own stored verdicts on 87%, the noise floor for any comparison |
| `deepseek/deepseek-v4.1-flash-1017` | ties flashx at 54/57 cases on one trial at about half the cost ($0.078 vs $0.143), lets onsite and relocation roles through where flashx calls a hybrid role remote (2026-10-23); the other 114 cases are not run |
| `z-ai/glm-5.3-flash`, `openai/gpt-6-luna` | $1.13 and $0.36 per 1,000 postings against flashx's $2.53 (2026-10-14, 210 stored postings), and drop 3 and 5 of 27 kept postings: luna splits fullstack roles into frontend plus backend in `workSplit` and they fall under `MIN_RELEVANT_SHARE` |

Every cheaper model misses more geo limits. `TESTED_MODELS` lists them best first and the Settings note quotes it.

## The remote gate

`classifyIsRemote` reads `{isRemote, hiringScope, locations}` off the merged answer and [remote-scope.ts](./remote-scope.ts) scores them, the same facts-then-policy split as relevance. Two verdicts come out of it:

- `isRemote: false` (regular in-person work after hire) is an ordinary drop, unless `isInPersonAccepted` (`location/location.ts`): the settings take hybrid or on-site and either the board lists only those or the posting's place is allowed. The pre-screen's isRemote gate follows the same switch.
- Only regular in-person work makes a role not remote: office days, a hybrid label, relocation, living near an office, on-site duties. Offsites, retreats, conferences, onboarding and occasional travel keep it remote, and so does an office rule only for hires near an office, because a lost valid posting costs more than a passed one. FACT 2 of `MERGED_PROMPT` and the pre-screen's isRemote carry the same wording. Under it the pre-screen made 31 isRemote drops over 390 cases, one wrong (2026-10-20).
- A board's remote label does not outrank the text: 8 of 104 passed postings carried it over lines such as "three days a week in the office" (2026-10-20).
- The model reads the board's fields (`posting-input.ts`): title, company and work type as `JOB BOARD LISTING` lines ahead of the apply form and the posting. Never the URL, because URL country codes and slugs read as residence limits. Never the board's location field: shown it, the model held 6 of 27 passed roles as geo, among them a company hiring in "any country in which we have a physical presence" under a board field of "USA". The pre-screen reads the posting and form alone, as its thresholds were measured.
- `geoOk: false`: the employer hires only in places out of reach (fewer than `REMOTE_SCOPE_MIN_LOCATIONS` named places, none in `ALLOWED_LOCATIONS`, not advertised worldwide). Not a drop: the job is withheld from email and Telegram, logged as `scraperGeoRestricted`, stored as status `geo`, and the dashboard shows it under its own filter with a badge naming the places.
- A posting stating no geography passes: silence is not a restriction.
- Global-hiring signals are the model's to read. FACT 3 ranks a hire-anywhere claim above a location line, since a board's field often cannot say worldwide, tells a "Work From Anywhere" perk from where the applicant may live, and reads "we cannot consider applicants outside the UK" as a restriction. Regexes for these phrases missed wordings and every language but English; their cases live in `merged-cases.json`, where the prompt rule missed none of 258 runs.
- A region is not one place. [location/regions.ts](./location/regions.ts) maps the region names postings hire by (EMEA, Europe, CEE, CIS, LatAm, APAC, EU, Nordics, DACH) to member countries; a region that covers an `ALLOWED_LOCATIONS` entry passes on its own, and one that does not counts as a single place toward the breadth threshold. The sets follow recruiting usage, not UN M49, which files Georgia, Armenia, Azerbaijan, Turkey and Cyprus under Western Asia, so an off-the-shelf continent dataset answers the wrong question; the map is hand-written and lists transcontinental members explicitly.

## The relevance gate

`classifyJobRelevance` reads `{area, workSplit}` off the merged answer and [relevance-score.ts](./relevance-score.ts) scores them: `area` must be one of `RELEVANT_AREAS`, and when the model answered a `workSplit`, the relevant areas must hold `MIN_RELEVANT_SHARE` of its points. Nothing else is judged in code.

- The taxonomy is data: `AREAS`, one `label: what belongs to it` line each, parsed by [area-lines.ts](./area-lines.ts), so a sales or management search uses the same gate. A user rewrites it in Settings, Role areas.
- `buildMergedPrompt()` builds `{{areas}}`, `{{areaDefinitions}}` and `{{areaShares}}` from that one setting, so the enum in the JSON shape, FACT 4 and the workSplit shape cannot name an area the gate does not know. Line order is the priority FACT 4 gives ("first match wins"); `other` is appended and is never relevant.
- Empty `RELEVANT_AREAS` turns the gate off. A relevant label the areas no longer name matches nothing, so the Settings form offers only the current labels and flags a stale one.
- `workSplit` is read as a share of the points the model handed out, not as raw points, because answers do not always sum to 100.
- The gate is asked only on a parsed description or a body of `RELEVANCE_MIN_CHARS` or more: on a half-loaded page a model guessed "backend" for half the cases.

## The pre-screen

[prescreen.ts](./prescreen.ts) asks `PRESCREEN_MODEL` (a decision model through OpenRouter's Decisions API, `POST .../alpha/decisions`) five yes/no questions before the first main-model call and drops the posting when P(yes) crosses `PRESCREEN_DROP`; everything else, a failed call included, goes to the main model. It exists for speed and cost: 0.35 s and $0.00015 a posting against about 20 s and $0.0036 for the default main model, and it skips 45-49% of main-model calls (2026-10-18).

- The thresholds are measured, not round (2026-10-18, 321 postings labelled by hand and by the main model's verdicts): the lowest real remote job scored 0.25 and the highest onsite 0.35, so isRemote drops under 0.15; the highest unrestricted posting scored 0.51 on gov, 0.05 on language and 0.09 on salary, so those drop over 0.80; isJob drops under 0.10 and loses one real posting in 162, a page opening with three paragraphs of company blurb at 0.05, which no threshold separates.
- A wrong drop is a lost job, so every rule fails open. A transport error, a non-2xx, a malformed body or a timeout (`PRESCREEN_TIMEOUT_MS`, 15 s, not `LLM_TIMEOUT_MS`) returns null and the main model decides. A 401, 402 or 404 means the key, the credit or the endpoint is missing (a custom `OPENROUTER_URL` that is not OpenRouter), so the pre-screen switches itself off until restart and logs once; a 400 is one posting's body and the next is asked. It never reports to model-health, so its outage cannot hold the queue the way the main model's does.
- A gate the main model cannot drop on is not asked to drop either. `getPrescreenGates` in `classify.ts` mirrors the off conditions: in-person accepted disables isRemote, `CHECK_LANGUAGE_REQUIREMENTS` off or no `ALLOWED_LANGUAGES` disables the language question, `MIN_MONTHLY_SALARY_USD` 0 disables salary. isJob and gov eligibility have no switch.
- The wording is the `PRESCREEN_PROMPT` setting, defaulting to [prescreen-prompt.ts](./prescreen-prompt.ts): one `# field` section per question with `YES:` and `NO:` lines. It copies the merged prompt's FACT text on purpose, so a change to one does not move the other's bench; a decision model weights concrete phrases over rules, and three questions say more than their FACT. Concrete phrases moved the language drops from 26/40 to 37/40, exchange rates in the salary question caught AUD and PHP figures (7/19 to 11-13/19), and one sentence allowing company paragraphs before the role lifted the lost posting from 0.05 to 0.12-0.14 (2026-10-18).
- The drop reason is `prescreen:<field>`, which keeps these drops apart from the main model's in the store.
- The e2e stand-in model answers every path, so the harness sets `PRESCREEN_MODEL=''`; a decisions request there would be counted as a posting.

## Pages no board handler knows

A page the generic handler read (`facts.handler === GENERIC_HANDLER`) is never judged on its JSON-LD description, which on careers sites is often one paragraph with no work type or city: the gates read the page text. On 47 live generic pages (2026-10-24, production merged prompt, temperature 0) isRemote was right 38 times on the description (7 in-person roles notified, 2 remote ones lost) and 45 on the page text (2 notified, none lost). A cheap model's own cut of the posting with its work-type label scored 43 and lost 3 remote roles, so the model never reads it.

- [job-names.ts](./job-names.ts) asks `EXTRACT_MODEL` only for what names the job: title and company reach the blocklists, the JOB BOARD LISTING lines, the stored row and the notification (cplusoft's banner `<h1>` and `admin@gmail.com` JSON-LD became the role and the employer). Its work type never reaches the gates or `facts.workTypes`: a confirmed work type outranks the model on the in-person question, and this is a model's reading.
- A posting whose source has no title field (a Telegram message) gets the same call: without it the blocklists, the stop words and the notification would have no title to read.
- A failed names call fails open to the handler's names and never reports to model-health, like the pre-screen; a refused model or key turns the step off until restart. The harness sets `EXTRACT_MODEL=''`; `tests/e2e/careers-site.test.ts` turns it on.
- The simhash still reads the JSON-LD description: a clean text is what dedup needs.

## The apply form

Many employers say who may apply only in their apply form; `JobFacts.applyQuestions` carries it from the ATS vendor (see [../../fetcher/src/ats/CLAUDE.md](../../fetcher/src/ats/CLAUDE.md)) and [apply-questions.ts](./apply-questions.ts) builds the model's input.

- The form goes first. `classify()` cuts the input at `LLM_MAX_PAGE_CHARS` from the end, so a form after a long posting would be the part cut. The block is capped at `MAX_BLOCK_CHARS` (2,500), and a question too long to fit is skipped, not stopped at: a short "Which country will you be working from?" after three long skill pickers was lost when it stopped.
- `APPLY_FORM_LIMITS` holds what real forms need (2026-10-15, 179 remote postings): 1 form asked over 25 questions, with its eligibility question first; the longest of 4,252 labels is 3,063 chars (a consent text); the largest picker has about 250 options.
- The language screen, simhash, keyword checks and `RELEVANCE_MIN_CHARS` read the posting alone: an English form on a German posting outweighs it by length. `classify.test.ts` pins the language half.
- FACT 3 reads a form question that names a place as its first rule. FACT 5 counts citizenship, nationality, clearance, named-visa and US work authorization questions ("Are you authorized to work in the U.S.?" asks for a US work status, ruled 2026-11-15), never sponsorship or work authorization tied to no named country.
- Bench: `EVAL_FIXTURES=merged-form-cases.json pnpm --filter @postingwatch/llm-bench eval:merged`, 59 Greenhouse and Ashby postings with their forms, labelled by hand. With the form, restricted jobs reach geo in 133/136 runs against 31/68 without, open jobs stay reachable 64/65, and the older cases score the same either way (2026-10-15).

## Settings

Configuration is `settings.jsonc` at the repository root (`SETTINGS_FILE` moves it), and an explicit `VAR=x` in the shell wins over it. The snapshot that enforces that is taken in [config.ts](./config.ts) before the file is read; a test and a scratch run both rely on their environment beating whatever is on disk. There is no `.env`.

Every setting is one entry in [settings-registry.ts](./settings-registry.ts): its file key (which is also the environment variable name a fetch run receives), its default, the note the file shows beside it, and the parse rule where its type's is not enough (a blank address means the default, a blank list is empty, a notifier toggle left unset follows its credentials). `config.ts` builds its object from the registry's reading of the environment and reads nothing else from `process.env` bar the two test stand-ins `TELEGRAM_API_BASE` and `GOOGLE_SEARCH_URL`; `settings-coverage.test.ts` fails on a third. `settings.ts` seeds the file and renders the dashboard's view from the same table. The API writes the file at start when it is missing (a `writeSettings` of the browser it picked, after the store lock), seeded from the shell and the defaults with a note beside each key; a save writes the keys it carries, and a key added later reads its default until the next save writes it in. The file is gitignored (it holds the API key, the bot token and the SMTP password) and written `0600`, the temp file included.

Rules of the write:

- `MERGED_PROMPT`, `JOB_SITES`, `AREAS` and the other `MULTILINE_KEYS` ([settings-schema.ts](./settings-schema.ts)) are stored as arrays of lines, joined with `\n` on read and split again on write. JSONC has no multi-line string, so the alternative is one escaped run the length of the prompt, which nobody can read or edit in place. `BLACKLISTED_URLS`, `BLACKLISTED_COMPANIES` and `EXCLUDED_LOCATIONS` are lists among them, one entry a line, because an entry may hold a comma ("Alation, Inc.", "Moldova, Republic of"); a shell's one-line value still splits on commas, and a single entry holding one is written with a trailing `\n` so it reads back whole. Every other array is a list and joins on `,`. A single-line value stays a plain string.
- JSONC is edited through `jsonc-parser`'s `modify`, not re-serialized, so comments and any key added by hand survive an edit.
- A path or address is stored as written, never as the absolute default it resolves to, or the first save would pin that default into the file. The view reads the registry's parse of the environment, not `config`, whose paths are resolved. An address entry is `blankIsDefault`, so a blank saved from the form is the default.
- A write is a rename over a temp file, because that file is the only copy of three secrets and a torn write loses them.
- The file is never read back to apply a change. `writeSettings` puts the submitted values straight into `process.env` and calls `rebuildConfig()`, which re-reads the environment into the object every module already imported. Reading the file instead would reintroduce the precedence bug above. A save deliberately beats a key set in the shell: the e2e suite starts an API under a quiet `JOB_SITES` and then saves the list a test wants the next run to walk.
- A hand edit counts without a restart. `reloadSettings()` reads the file again before a fetch run starts and before `GET /api/settings` answers; without it a run walked the list the API started with, and a form seeded from that copy wrote it back over the edit. The reload never touches a key set in the shell (`reloadSettingsFile` in `config.ts`), a key the file drops falls back to its default, and a file that does not parse is skipped with a warning. It cannot catch a hand edit made while the Settings page is open, which that page's save still overwrites.
- Five keys are read once at start, and their notes say so: `API_HOST`, `DASHBOARD_PORT`, `DATA_DIR`, `CLASSIFY_WORKERS`, `PORTLESS`.
- A change reaches a running worker because nothing captures `config` at import time: every read is `config.x` at call time, the model's key and name included.
- A text handed to a fetch run (`MERGED_PROMPT`, `JOB_SITES`, `PRESCREEN_PROMPT`) is capped at `ENV_TEXT_MAX`, 32,000 characters: a run receives it as an environment variable, which Windows caps at 32,767 characters.

### The job sites

`JOB_SITES` is the list the fetcher walks, a URL per line, stored as lines like `MERGED_PROMPT`: a URL may hold a comma.

- A comment is a line of the value, not a JSONC comment. `modify` replaces a key's whole value, keeping the comments around the key and dropping any inside it, so a `//` line survives a save only as data. [job-site-lines.ts](./job-site-lines.ts) holds `COMMENT_MARKER` and the line reader, and imports nothing, so the dashboard bundles the same marker the fetcher skips.
- A URL line holds the address and nothing else. `new URL` takes a space in a path, so `https://a/jobs // note` would be walked as one broken address. `isWebAddress` refuses whitespace and any scheme but http(s); the save names each bad line (five at most, then a count, since a pasted page would otherwise make a 1 MB 400), and the fetcher skips and logs one that a hand edit let through.
- The default list is `DEFAULT_JOB_SITES` in [default-job-sites.ts](./default-job-sites.ts), notes and switched-off boards included: what an install without the key walks and what a seeded file starts with.
- Unset means real boards. Anything that runs the fetcher on scratch settings sets `JOB_SITES` itself; the e2e harness blanks it and hands each run its own list.
- The catalog is the same boards for any search. The default list has one search's titles in its URLs, so the setup wizard renders `JOB_SITE_CATALOG` in [job-site-catalog.ts](./job-site-catalog.ts) instead: each board once, with the scope it serves (`any`, `software`, `web-frontend`; a search of one scope also uses every wider one) and a URL template (`{{keyword}}` encoded for a query, `{{slug}}` for a path, `{{days}}` the age window where the board filters by days, rounded up to the board's own date menu, read off each board's HTML or bundle on 2026-10-09). A board whose path is a category is fixed and scoped `web-frontend`. The catalog is rendered once per search keyword, since the keywords are job titles and a board is searched for each. `tests/job-site-catalog.test.ts` fails when the catalog's hosts and the default list's drift apart.
- The catalog's order is by postings passed over 14 days, best first, measured 2026-10-09 (LinkedIn 394, Google 105, ATS 21, Welcome to the Jungle 17, Working Nomads 16, nine boards 0). Re-check on a store with `sqlite3 -readonly data/postingwatch.db "select site, sum(status='passed') from jobs where created_at > (strftime('%s','now')-14*86400)*1000 group by site order by 2 desc"`.
- Google is listed once, with no placeholder. The handler ignores the query and sweeps every keyword from one line, and a second line skips with a warning: two lines ran identical sweeps in parallel (127 extra URLs in 25 runs, 2026-10-23). `tests/job-site-catalog.test.ts` pins it.
- `GOOGLE_SEARCH_MATCH` ([search-match.ts](./search-match.ts)) says how the titles combine: `any` means one of the titles matches (the Google sweep ORs the spellings, the catalog lists a board with a placeholder once per title); `all` means every one does, one search holding every title and an ATS title must hold them all. The ATS poll still passes a title on `KEYWORDS` alone, and the ATS title screen matches a short title or keyword only as a whole word (`matchesSearchTitle`, `findKeywords`).
- Every keyword counts only as a whole word in `utils.ts` (a plural, a version or a js spelling allowed): as substrings "go", "sast" and "lever" sat inside "good", "disaster" and "leverage" and let every posting through the keyword gate.

### The wizard's draft

`draftSearchSettings` in [search-brief.ts](./search-brief.ts) is the setup wizard's model call: three asks at once through the exported `askModel` (search terms, role areas, where and how), so they count toward no outage. One prompt for every field made the default model reason past the cap on 7 of 31 drafts, so each part's prompt is short, and a part whose answer is still cut is asked once more with twice the room before the draft fails. The call is capped at `DRAFT_MAX_TOKENS` (8000) because the cap counts a reasoning model's thinking: at 2000 the answer stopped mid-areas and jsonrepair closed it into a draft with every later field defaulted; `askModel` fails a capped call whose `finish_reason` is `length` instead (`AnswerCutError`). The model is shown `DEFAULT_AREAS` as the worked example and answers one lenient object; what comes back is made valid in code, not prompted for:

- area labels normalised and deduplicated, `other` dropped, relevant areas kept only where an area defines them, an answer naming no wanted area refused;
- languages matched to `supportedLanguages()` and dropped otherwise; the home city's language is kept when hybrid work there is accepted;
- a figure of 30,000 or more read as yearly; the search keyword falling back to the first wanted area;
- an allowed place split at its comma and a region listed as its countries, because the gates match "Munich, Germany" to neither Munich nor Germany; an exclusion phrased relative to a place ("outside the US") dropped; the employer's country is no place;
- a stop word that only repeats an unwanted area's label dropped, since the area sorts those postings and the word sits in wanted titles too; an industry limit goes in keywords rather than areas.

The merged prompt is never generated: it reads these settings through its placeholders. A draft takes 30-60 s on the default model, 100 s with a retry.

### What the form suggests

`readOptions()` in [settings.ts](./settings.ts) assembles the autocomplete lists, and each is something this process can vouch for, so a chosen value cannot miss what it is matched against. Languages come from `supportedLanguages()` (franc's trigram models plus what cld3 can report), because a language outside that set can never be detected; the form refuses a custom one there. cld3 reports Hebrew as `iw`, mapped in `language.ts`. Locations are the places already on record first, then `gazetteerNames()`: countries, ISO-3166-2 subdivisions and cities over 100k. Country names come from `select: 'alias'`, because ISO's short names are "Russian Federation" and "Czech Republic" and no posting writes those. The city list has no aliases ("Bengaluru", not "Bangalore"), so the field takes custom values: no gazetteer covers how postings write places.

## The ghost verdict

[ghost.ts](./ghost.ts) stores `ghost` (`ghost | clear | unknown`) and its `ghost_signals` on the row at submit, so `POST /api/jobs` answers with it. About 1 in 5 postings is a ghost (Greenhouse reports 18-22% a quarter), and every signal also fires on honest postings, so the flags are recorded and never drop a job.

| Signal | Weight | Fires when |
| --- | --- | --- |
| `closed` | 2 | found closed within `CLOSED_FAST_MS` (3 days) of posting: at the first look (`skipReason` `closed`), by the extension reading a posting on record, or by the fetcher's second look |
| `intermediary` | 2 | the poster hires for someone else: "on behalf of", "our client is", an unnamed "leading company is seeking", "the marketplace that connects" |
| `reposted` | 1 | `posted` starts "Reposted", or the first 600 chars of the text carry the label |
| `stale` | 2 | posted `STALE_DAYS` (30) or more before `created_at`, not before today: the backfill is months late |
| `evergreen` | 2 | the posting says it is no live vacancy |
| `template` | 1 | LinkedIn's generator headings: Company Description, Role Description, Qualifications |
| `sibling` | 1, however many listings it names | same site, company and `titleKey`, created `SIBLING_DAYS` (1-60) earlier, with a parsed body; or a job whose text fingerprints alike, kept as its own row, from any site on any day (each names the other) |
| `newUrl` | 1 per relisting, 2 at most (`REPEATS_COUNTED`) | a merge from the same `site` `RELISTED_MIN_DAYS` (3) or more after the job |
| `model` | 2 when it says ghost, 0 when real | the model's answer to [ghost-model.ts](./ghost-model.ts)'s question, asked once per press of the job page's button and replaced by the next press; never asked unprompted (about $0.0009 and 3.6 s a call, 18 of 20 labelled postings right, 2026-10-09) |

- A score of `GHOST_SCORE` (2) is a ghost. Below it, a page too thin for the relevance gate is `unknown`. A status-only entry or a bot wall is always `unknown`.
- A LinkedIn "Reposted" label predicts a posting that stays up, not one that vanishes: of 636 sent LinkedIn postings looked at again over a month, 1 of 62 reposted ones had closed within 3 days against 90 of 574 others (2026-10-09). It keeps weight 1. The generator headings (`template`) closed fast on 8 of 13.
- The second look: `listRecheckCandidates` names passed or geo jobs of a site `RECHECK_AFTER_MS` (2 h) to 3 days after posting, not looked at for `RECHECK_EVERY_MS` (20 h) and not yet found closed; the fetcher reads each in the main browser at the end of a run ([../../fetcher/src/recheck.ts](../../fetcher/src/recheck.ts)) and `recordRecheck` dates the look and adds `closed`. Surveyed 2026-09-23: of 145 LinkedIn postings on record 30 had closed, 12 of the 36 posted 24-48 h before.
- The blacklist is not a signal. Boards and agencies blacklisted for posting ghosts are the labelled set the phrase lists were measured against: `intermediary` hit 42 of their 115 rows and 78 of the 2,770 others, every one a board or an agency. A blacklisted company is dropped by its own gate anyway.
- A sibling counts once, never alone. Counting each earlier listing read agencies relisting one role right, but a live check of all 31 sent postings flagged on siblings alone in one month found 15 distinct openings at one employer (a company listing once per country), 4 relistings and 12 unsure, while 12 of 15 relistings under a new address were ghosts. The earlier row needs a parsed body: a career page parsed as a JSON blob titled "Single Position" read as one role relisted four times.
- A sibling must share the site, because most cross-site pairs were one posting reaching a second board days later: one posting had one Google copy, then eleven LinkedIn copies two days on.
- `newUrl` compares `site`, not the host, because the fetcher's LinkedIn rows arrive from `in.`, `se.` and `br.linkedin.com` under one site.
- A merge carries the merged row's signals into the job, all but `sibling`, which named the job itself. Otherwise a repost the extension marked would read as clear once merged into its original.
- `rejudgeGhosts` at API start judges every stored ghost again from its stored signals, so a lowered weight clears what it no longer flags without losing a second look's `closed` or a merge's `newUrl`, which a fresh assessment would. `backfillGhosts` fills rows with no verdict.
- A sibling names its earlier listings as data (`jobs`) as well as in its text, for the job page to link.
- The evergreen list is narrow on purpose. Broad phrases matched page chrome and boilerplate far more than ghosts ("always looking for" 22 postings, "talent pool/community" 31, "future opportunities" 17; 2026-09-23); the kept list hit 9 postings, each saying it was no live vacancy. Review new hits with `sqlite3 data/postingwatch.db "SELECT id, ghost_signals FROM jobs WHERE ghost_signals LIKE '%evergreen%'"`.
- `GHOST_AS_DROPPED` applies at read time through `shownStatusSql` in [jobs.ts](./jobs.ts). The list, the counts, the digest and the Telegram stream read a passed or geo ghost as dropped, and turning it off restores every row. A ghost it held back was never notified, so turning it off lets the next digest send it.
- Left out on purpose: a salary-law check (needs a jurisdiction table, and remote postings blur which law applies), "no named team" (fires on most postings), and a company's posting volume (large employers list as many roles in three days as the boards do).

## Logging

`data/api-<id>.log` and `data/fetch-<runId>.log` are one JSON record per line, one file per API process and per fetch run. They are for debugging: the dashboard reads runs and jobs from `data/postingwatch.db` through the API, and the drop reason it shows is the `reason` the classifier stored, not a parsed line.

- [debug.ts](./debug.ts) is the sink. `log(msg, level)` writes a free-text record; `logEvent(event, fields, msg, level)` a structured one. `startRun(id, prefix)` opens the file and prunes older ones of the same prefix; each process wires `fmt.setLogEvent`.
- [log-formats.ts](./log-formats.ts) declares the structured events. A drop entry also exposes `reason(args)`, and `classify.ts` stores exactly that string on the job: one definition for the log line and the dashboard badge. Add a drop there, never as a bare string.
- `site` is attached automatically: the fetcher scrapes inside `withSite(site.name, ...)` (AsyncLocalStorage) and the worker classifies under `withSite(job.site, ...)`. Sites scrape in parallel and interleave in one file, so never infer the current site from a preceding line.

## Storage and dedup

One SQLite file, `data/postingwatch.db` ([db.ts](./db.ts), better-sqlite3, WAL, `PRAGMA user_version` = `SCHEMA_VERSION`, 12). Only the one store in use is carried forward: a version-7 file has each stored `workType` turned into a `workTypes` list, a version-8 file gains `list_pages`, every older file has its `urls` and `list_pages` keys re-spelled by the current `canonicalUrl` and each job whose own address keys to another job merged into that job (v12: v11 as first shipped re-keyed without merging and left 71 such LinkedIn jobs on the live store, 2026-11-05), and anything under `OLDEST_VERSION` (7) is refused at open. An existing file is copied to `backups/postingwatch-before-v<N>-<stamp>.db` beside it before any migration (`VACUUM INTO`; the daily rotation skips the name, so it stays until removed by hand), because the daily copy runs after the start-up prune and can be a day old. Four tables:

- `jobs`: one row per posting, status `pending`, `processing`, then `passed`, `dropped`, `geo` or `failed`, the verdict, and the submitted `JobFacts` as JSON, never cleared (the text body lives there). [jobs.ts](./jobs.ts) owns intake and the list; [queue.ts](./queue.ts) the verdicts.
- `urls`: every address ever listed: canonical URL, its own simhash, recency, and the job it belongs to (`job_id`, null for an imported address). [urls.ts](./urls.ts) owns it. `canonicalUrl` ([url.ts](./url.ts)) drops the query string except an id-carrying param (`?jk=`, `?jobId=`): stripping it collapsed every Indeed posting into one `/viewjob` row.
- A LinkedIn posting is keyed `https://www.linkedin.com/jobs/view/<id>/` (v11, 2026-11-05), the extension's own link: the fetcher reads it as `<cc>.linkedin.com/jobs/view/<slug>-<id>` under any country subdomain, so one posting held two jobs (429 and 897). The v11 step keeps one row per key, the first by having a job, then sitting at the key, then lowest job id, with the group's first simhash and latest `last_seen_at`; every other job on the key merges into the kept one in the migration itself (its addresses move, its row goes), so one posting has one job. A merged duplicate's ghost signals are not carried: `rejudgeGhosts` judges the kept job again at API start. On the live store on 2026-11-05, 3,877 posting ids sat under several keys and about 2,313 jobs were duplicates (83 of them notified, all copies of a posting another job holds), and merging them was agreed.
- `ats_boards`: the employer boards the ATS sweep reads (`provider` + `token`) and how each last read went (`lastPolledAt`, `misses`, `etag`). [ats-boards.ts](./ats-boards.ts) owns it; the fetcher reaches it only through `/api/ats/boards`. A table of its own, not derived from `urls`, because that record is pruned and a board found once must outlive its postings.
- `list_pages`: the pages a fetch read as a listing rather than a posting (`url`, `read_at`). [urls.ts](./urls.ts) owns it; `filterLinks` skips a page read within `LIST_PAGE_RECHECK_DAYS` (3) and claims it again after, and `knownUrls` lists it in that window, because re-reads led only to postings already read (measured in [../../fetcher/src/CLAUDE.md](../../fetcher/src/CLAUDE.md)). Pruned with `urls`, never inside that window.

Known means a row in `urls`, by canonical URL. One job has many addresses: the listed link, the landing page after a redirect, and every copy whose page fingerprinted the same. No id is guessed from the path: `jobIdKey` (the longest digit run, which two postings under `/2026/` shared) is a display id for logs and the digest, and a second spelling of a known posting costs one detail fetch before simhash merges it.

- `filterLinks` answers only what is neither on record nor claimed. Claims are an in-memory map in `jobs.ts`, keyed by canonical URL, per database: two site workers of one fetch cannot both fetch a job, and a fetch that dies leaves nothing behind. The fetch reporting finished releases what it never submitted (`releaseLinkClaims`), so links over `MAX_DETAIL_FETCHES` or whose page failed are the next fetch's; boards list newest first. A claim held for a full six hours was skipped by every run in between, so six hours now bounds only a fetch that dies unreported.
- `submitJob` puts the listed and the landed URL on record with the new job in one transaction, and answers `known` instead of queueing when either already is, with the job's `jobStatus`. Nothing is queued twice, but a later reader's work types fill a job that stated none, and a `passed` or `geo` job meets the free checks that read them again (`screenStatedWorkTypes`: work type, allowed place; never a model call): LinkedIn's guest page shows no workplace type, the signed-in page the extension reads does. A job that already states work types keeps the first reader's. Only a match by the posting's own address fills (a landing page alone can be a closed posting's board, held by another job); a `processing` job is left alone, because the worker settles it from the facts it claimed; a `skipClassification` entry is filled but never screened, as the classifier never screens it.
- At classification, before any check, the page's fingerprint is compared against every URL fingerprint (`findSimhashMatches`: a query, no cache; the job's own URLs are skipped so a requeued job never matches itself). A hit on a URL with a job is a `duplicate` outcome: `mergeJob` moves the URLs over and deletes the row. A hit on an imported URL (no job) is a drop, and the URL joins the job. Only a parsed description (`MIN_PARSED_DESCRIPTION_CHARS`, 200) is stored as a fingerprint, on the URL, whatever the verdict; a page-text fingerprint is matched but never stored, because it carries per-board chrome that would poison dedup for every later copy.
- The fingerprint is taken from the description's plain text (`markdownToText`), never the markdown: a board that numbers a 12-item list and one that bullets it would otherwise sit 24 bits apart on a short posting, past the threshold.
- A fingerprint gives each distinct word one md5 vote and matches within `SIMHASH_THRESHOLD` (16) bits. A vote per occurrence let common words set most bits: on a store of 4,519 postings (2026-09-27) unrelated postings sat 36 bits apart, the closest 5, and 390 of 949 merges joined unrelated postings. With one vote per word they sit 55 apart, the closest 25, and 99% of near-identical copies stay within 16. A pile of merges just under the threshold means unrelated postings merge again: `grep -h '"scraperMergeSimhashDup"' data/api-*.log | grep -o '"distance":[0-9]*' | sort | uniq -c`.
- A posting the free checks drop keeps its fingerprint, with no model call. A copy stating no work type or place is screened with those of the nearest copy that states them (`withCopiesFacts`): LinkedIn's guest page shows no workplace type where the signed-in page says on site, so without this a guest-page copy of an on-site posting passed.
- A copy merges only into one that got past the free checks. A copy a free check dropped from its own facts may be another listing of the same text, posted for another place or arrangement or reposted by a blacklisted agency, so a copy that passes is classified on its own and can still be sent. `isFreeCheckReason` tells those drops apart by their stored reason.
- The other order keeps the first verdict: a copy classified first is sent on what it states, and a later on-site copy is dropped without demoting it. Both name each other as siblings (`recordSiblings`), as every copy kept apart from a match does, so the sent job's page links the dropped one.
- An API that dies mid-classification leaves `processing` rows; `recoverProcessing` requeues them at startup.
- `claimNextJob` is one `UPDATE ... RETURNING`, so concurrency is safe without a lock. Do not add an in-memory queue in front of it: the row is the queue.

### Housekeeping and backups

The API runs these at start and every 24 h (`packages/api/src/housekeeping.ts`): `pruneUrls` deletes URLs past `SEEN_TTL_DAYS` (ten times `MAX_AGE_DAYS` while that is 0), then jobs left with no URL (re-listing bumps `last_seen_at`); `reclaimFreePages` hands the freed pages back (`auto_vacuum = INCREMENTAL`, set at open, one rebuild for a file without it); `backupIfDue` takes a snapshot when the newest archive is a day old.

- A backup ([backup.ts](./backup.ts)) is `VACUUM INTO` from a read-only connection, integrity_check plus counts on the copy, gzip, integrity_check on the live file, and only then the rotation (`DEFAULT_KEEP`, 2). Never prune before the copy is verified.
- `pnpm restore` refuses while an API holds `data/api.lock`, because the file it has open would not be the one restored.

## Tests

- Store tests use an in-memory database: `openDb(':memory:')` in `beforeEach`, `closeDb()` after; nothing is mocked in `urls.ts`, `jobs.ts` or `queue.ts`. Link claims are per database, so a fresh `openDb` forgets them too.
- `classify.test.ts` queues through `filterLinks` + `submitJob` and classifies the claimed row, settling a `duplicate` outcome with `mergeJob`, because the simhash gate reads the `urls` table.
- `notifier.test.ts` asserts `buildText` returns `''` when there is nothing to report; `buildText` has an early return for that, preserve it.
- `settings-coverage.test.ts` greps `config.ts` for `process.env` reads, so a setting read outside the registry fails it.
- `log-formats.test.ts` pins which drop reasons count as free checks, so moving a gate across the simhash merge fails it until `isFreeCheckReason` follows.
