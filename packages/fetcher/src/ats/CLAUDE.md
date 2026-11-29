# ATS vendor boards

A job source that is neither a board nor a search engine: the employer's own applicant tracking system, read through the public JSON its vendor serves the careers page from. No browser, no session, no bot wall, and no result ceiling: a board answers with everything it has open. Boards are discovered from the ATS job URLs every other site yields, kept in the API's `ats_boards` table, and polled every run. The posting's apply form is read too, for every vendor that serves it, and goes to the classifier ahead of the posting text.

Wired in as [`atsHandler`](../handlers/ats.ts) behind the pseudo-URL `https://ats.local/boards` in `JOB_SITES`. Nothing navigates there; the handler declares a `feed` list source, which replaces navigation, and a `cached` detail source, which serves what the list already downloaded.

| Concern | Where |
| --- | --- |
| one entry per vendor: the job URL shape, the list URL, the payload parser, limits, `searchSites` | [providers.ts](./providers.ts) |
| which boards a run reads, and what a poll does to a board's record | [registry.ts](./registry.ts) |
| where each vendor serves a posting's apply form, and which fields are the employer's | [apply-forms.ts](./apply-forms.ts) |
| the sweep: harvest, global search, poll, screen, health report | [../handlers/ats.ts](../handlers/ats.ts) |
| the registry's HTTP calls (`knownUrls`, `listBoards`, `registerBoards`, `recordPolls`) | [../client.ts](../client.ts) |
| the form request on every detail path (`withApplyForm`) | [../scraper.ts](../scraper.ts) |
| the vendor survey: who publishes what, who is left out and why | [ATS-APIS.md](../../../../ATS-APIS.md) |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| add a vendor whose list call carries the body | an `AtsProvider` entry in [providers.ts](./providers.ts) (`name`, `tokenFromUrl`, `listUrl`, `parse`, `searchSites`; `format: 'xml'` for an XML feed, `hydrate` when the list omits the body or the workplace, `limits` when the vendor documents one) and add it to `PROVIDERS` | `pnpm vitest run packages/fetcher/tests/handlers/ats.test.ts packages/fetcher/tests/handlers/ats-detail.test.ts` |
| read a vendor's apply form | an `ApplyFormSource` in `APPLY_FORMS` in [apply-forms.ts](./apply-forms.ts) (`host`, `path`, `request` with its `parse`), then a posting in [tests/e2e/scenarios/apply-forms.ts](../../../../tests/e2e/scenarios/apply-forms.ts), which [tests/e2e/apply-forms.test.ts](../../../../tests/e2e/apply-forms.test.ts) serves on `<vendor host>.localhost` | `pnpm vitest run packages/fetcher/tests/handlers/apply-questions.test.ts` |
| change how many boards a run polls | `ATS_BOARDS_PER_RUN` in `settings.jsonc` (0 = every board, the default) | `pnpm fetcher` |
| change requests in flight for a vendor publishing no limit | `ATS_BOARD_CONCURRENCY` (default 6); a vendor's own limit is `limits` on its provider | `pnpm fetcher` |
| change when a board that keeps missing leaves the rotation | `ATS_BOARD_MAX_MISSES` (default 5 consecutive 404/410s); the counting is `applyPollResult` in [registry.ts](./registry.ts) | `pnpm vitest run packages/fetcher/tests/handlers/registry.test.ts` |
| change the age window | `MAX_AGE_DAYS`, shared with every source; both `withinAgeWindow` in [../handlers/ats.ts](../handlers/ats.ts) and the classifier's own age gate (`scraperDropAge`) enforce it, so widening one alone changes nothing | `pnpm fetcher` |
| change when a vendor counts as broken | `BROKEN_PROVIDER_MIN_BOARDS` in [../handlers/ats.ts](../handlers/ats.ts) | `pnpm vitest run packages/fetcher/tests/handlers/ats.test.ts` |
| keep a company's boards out of the sweep | `BLACKLISTED_COMPANIES`; `selectDueBoards` drops a board whose token names one | `pnpm vitest run packages/fetcher/tests/handlers/registry.test.ts` |
| change the form's size cap | `APPLY_FORM_LIMITS` in `packages/core/src/apply-questions.ts` (25 questions, 2,000-char labels, 500 options), which the API refuses beyond | `pnpm test` |

A provider's `url` must be the vendor's canonical board URL, rebuilt from the token and id where the payload offers another (Greenhouse's `absolute_url` is the employer's careers page, Recruitee's `careers_url` a custom domain, Workable's `shortlink` names no account). The Google sweep finds the same posting under the vendor URL, and dedup keys on it.

## Discovery

- Every ATS job URL names its board (`jobs.lever.co/<token>/…`, `job-boards.greenhouse.io/<token>/jobs/…`). `harvestBoards` reads every URL on record (`GET /api/urls`) each run and registers what it names (`POST /api/ats/boards`), so the registry grows on its own. The first harvest seeded 735 boards from 13.9k URLs.
- [google.ts](../handlers/google.ts) registers explicitly as well: `atsBoardsIn` reads the board out of every result and `registerBoardsIn` posts it. Each provider declares `searchSites` because no vendor can enumerate its customers, so a search result naming a board not yet held is the only route to that employer. Over 30 runs Google named 187 boards and was the only source for 169 of them, against 68 named by every other site combined (measured before 2026-10-23).
- The link Google found is still fetched. Whichever source reserves the URL first wins, so the overlap costs one browser page load and buys the posting this run instead of next sweep.
- A URL naming no board registers nothing: `jobs.workable.com/view/<code>` carries no account, only `apply.workable.com/<account>/j/<code>` does.
- EU hosts name a board too (probed 2026-10-23): `job-boards.eu.greenhouse.io` boards list on the shared `boards-api.greenhouse.io`, while `api.lever.co` answers 404 for a `jobs.eu.lever.co` account, so those are the `lever-eu` provider on `api.eu.lever.co`.
- `registerBoards` adds only boards not yet on record and `recordPolls` replaces the read fields of the boards polled. Both are row-level writes, so Google registering a board while the ATS sweep polls loses nothing; a board found and never saved would be gone for good, since its job link was never emitted for the URL record to re-derive.
- `ats_boards` is its own table, not derived from `urls`: that record is TTL-pruned, so a board found once would be forgotten as soon as its postings aged out.
- Discovery is the ceiling. A free MIT directory of tokens confirmed against the vendors' APIs carries 7,374 boards on Greenhouse and Ashby alone, vendors already read here, so seeding from it needs no new provider ([ATS-APIS.md](../../../../ATS-APIS.md)).

## What earns a provider entry

- A vendor belongs here when one list call answers with a whole posting, body included. Every screen then runs before a detail page would have been fetched, and the survivors need no fetch at all. `PROVIDERS` holds thirteen entries: twelve vendors plus Lever's EU instance. Personio is the one XML feed (`format: 'xml'`, so the poller hands `parse` raw text).
- SmartRecruiters is the exception: its list omits the body, so `hydrate` fetches it per surviving job, not per posting on the board. Greenhouse drops `content=true` from its list for the same economy (okta's board is 4.1MB with it, 397KB without) and hydrates survivors.
- Two kinds of vendor are left out though their JSON is public and keyless, both listed in [ATS-APIS.md](../../../../ATS-APIS.md). Stub lists (Workday, Rippling, BambooHR, Oracle, Eightfold, Fountain) return title and location and no body, so each posting would cost a second request; Workday had ten times the URLs on record of any other unread vendor and would need the `hydrate` path. Undiscoverable boards (Manatal publishes no job URL, a Homerun posting sits on the employer's own domain) are never named by a URL.

## Workable is read whole, not board by board

- Workable is the one vendor with a cross-customer search (`jobs.workable.com/api/v1/jobs`); every other vendor surveyed 404s every global endpoint tried. It takes `query`, `day_range` and `workplace`, pages 20 at a time through an opaque `pageToken`, and rejects `limit` above 20 with a 400.
- `listAll` on the provider is the whole Workable path, and `searchGlobally` takes any vendor that answers off the board rotation, because the search reaches employers the registry has never seen. Measured once: 628 boards polled instead of 736, matching postings 68 to 79.
- A vendor whose search returns nothing, or throws, keeps its boards in the rotation. The endpoint is undocumented, so the per-board path stays as the fallback.
- Search results are still screened on title. The vendor matches the body too, which turns a React mention in a backend posting into a hit.
- `remoteOnly` narrows at the source only while `WORK_TYPES` is exactly `remote`.

## Poll budget: every board, every run

- Only SmartRecruiters (10 requests a second, 8 concurrent) and Personio (two of five tenant probes answered 429) rate-limit these endpoints; each declares `limits` and `runPool` paces its pool to it. The others answered a 40-request burst at 10 concurrent with 200s throughout, at 36-57 requests a second. So `ATS_BOARDS_PER_RUN` defaults to 0, every board: a cap bounds transfer, not anyone's quota.
- `If-None-Match` is what makes that affordable. Greenhouse and Ashby, the two largest payloads and 60% of the registry, answer 304 with an empty body; Lever and SmartRecruiters send an ETag and ignore it on the way back; Workable and Recruitee send none. A measured second sweep: 735 boards in 35s, 438 of them unchanged, 25,954 postings scanned, 254 matching.
- `LIST_TIMEOUT_MS` is 90 s because one Ashby board decompresses to 32.5MB and timed out at 20 s with 700 others in flight. It has to succeed once; after that its ETag revalidates free.
- A 404/410 is a definitive miss and counts toward `ATS_BOARD_MAX_MISSES`; a network error counts for nothing, so an outage cannot retire the registry. A retired board stays on record: its URLs are still there, and deleting it would rediscover and re-poll it forever.
- Each vendor polls in its own pool, so one vendor's cap cannot slow the rest.

## What the list call carries

- Title, company, location, work type, posting date and the body. The age, keyword and work-type screens all run on the list, and `postingText` builds the text a browser fetch would have read, so a job found here and through Google fingerprints identically for the simhash deduper ([ats.test.ts](../../tests/handlers/ats.test.ts) pins the exact string).
- The work type and the place come from the payload, never from a rendered page's JSON-LD, which could say remote and nothing else. Without them, hybrid postings in Hamburg and Berlin passed with the place rules never applied.
- Vendor flags that look like a work type are not one. Ashby's `isRemote` and Breezy's `is_remote` are set on hybrid postings too (37 of 37 and 15 of 16, 2026-10-03), so only `workplaceType` and `remote_details.value` count. Workable's `telecommuting` is true for remote only (33 of 33), and its false covers on-site and hybrid alike, so `hydrate` reads `workplace` off the job's own record (`apply.workable.com/api/v1/accounts/<account>/jobs/<code>`) for each surviving posting the flag leaves unknown, failing open. The widget list has no such field, and an on-site Dubai posting passed as unknown on 2026-11-24.
- No other vendor here publishes a workplace the list leaves out (checked 2026-11-24): Teamtailor's feed and its JSON-LD carry none (0 of 39 items), Personio's XML and `search.json` only the office's name, Dayforce only `IsVirtualLocation`.
- SmartRecruiters has no on-site flag: both flags false is on-site, as its pages say (29 of 29 across 6 boards, 2026-10-03). Greenhouse has no work-type field, so its place's own Remote or Hybrid words decide, as on its board pages.
- A posting with no date is kept: silence is not evidence that it is stale.

## Apply-form questions

Many employers ask who may apply only in the form ("Are you legally authorized to work in the U.S.?", "This role is open to candidates in the US or Canada"). On 2026-10-15, 39 of 68 forms of passed Greenhouse and Ashby postings asked about work authorization or residence, and 23 named a place the model had not seen. So the posting is classified with its form.

| Vendor | Keyless source | The employer's own questions |
| --- | --- | --- |
| Greenhouse | `boards-api…/jobs/<id>?questions=true` | `question_<id>` fields; standard fields, uploads, `location_questions` and the EEO `compliance` block are left out |
| Ashby | `POST jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting` (the posting page's own query; the board API has no form) | fields outside `_systemfield_*`, no `File` |
| Recruitee | `<company>.recruitee.com/api/offers/<slug>` → `open_questions` | no `infobox` (a notice) and no `file` |
| Lever | the posting's `/apply` page source, EU host included: each card's template is JSON in a hidden `cards[<id>][baseTemplate]` input | the cards' fields, no `file-upload`; name, contact, links and the EEO survey sit outside the cards |
| Workable | `jobs.workable.com/api/v1/jobs/<view id>/form` for the board, `apply.workable.com/api/v1/jobs/<code>/form` for a careers page | `QA_` (the job's) and `CA_` (the account's) fields, no `file` |
| Jobvite | the posting's `/apply` page source: `applyFields`, one line of JSON in the Angular `preloadedData` script | positive `fieldId`s; Jobvite's own fields are negative and 0 is a divider |

- `APPLY_FORMS` is a table of its own, not a provider field: it reads the vendor's posting URLs (EU Greenhouse and Recruitee's `/l/<lang>/o/` included), which is wider than `tokenFromUrl`, and Jobvite has no board feed at all. `fetchApplyQuestions` asks for the first of the landed and the listed URL that names a posting, since Greenhouse often redirects to the employer's site.
- No browser and no click. Clicking Apply in a browser loads the same Workable JSON and serves the same Lever and Jobvite page source a plain request gets, and a request also covers this sweep's postings, which never open a tab.
- A form is asked on the posting's own origin (Greenhouse's on `boards-api` beside it), and a `.localhost` suffix reads as the vendor's host, so the e2e suite serves every vendor itself ([tests/e2e/apply-forms.test.ts](../../../../tests/e2e/apply-forms.test.ts)) and never reaches one.
- `withApplyForm` in [scraper.ts](../scraper.ts) asks once per posting, for every detail source, so a vendor link from Google or any board gets its form too. It skips walls, empty loads and handler skips. A posting core then drops on a free check cost the request too.
- Every posting waits on a request, so the form has its own 5 s timeout (`FORM_TIMEOUT_MS`), and this sweep's postings run `FETCH_WORKERS` at a time.
- Fails open: a vendor error or a closed posting leaves `applyQuestions` unset, logged as `atsApplyFormFailed` at warn, and the posting is classified on its text. Every form that answers logs `atsApplyFormRead` at debug (vendor, posting, request, question count, ms), so the run's log shows which postings had a form and which held none of the employer's own questions. A form is cut to `APPLY_FORM_LIMITS` before it is sent, since the API refuses more and a refusal would lose the posting.
- A plain Yes/No option list is dropped; it says nothing the question does not.
- A copy found later through a vendor does not reopen a settled verdict: a LinkedIn copy that passed first stays passed, and the vendor copy merges into it unread.
- Not read: SmartRecruiters asks its screening questions only after the applicant's details are posted (its `/assessment` call answers 404 before that, checked 2026-10-15); LinkedIn Easy Apply, Workday and iCIMS need an account.

## The age window decides the yield

These boards list what is open, not what was posted. Over 200 boards, 19,230 postings carried 346 frontend title matches, of which:

| Window | Matches |
| --- | --- |
| 2 days | 11 |
| 7 days | 36 |
| 14 days | 83 |
| 30 days | 137 |
| unbounded | 346 |

At `MAX_AGE_DAYS` 2 an ats-only run read 4,695 postings and matched nothing.

## When the reader breaks

- The failure that matters is silent: a vendor changes its payload shape, every board still answers 200, and the sweep reports a healthy zero. `reportSweepHealth` calls a vendor broken when at least `BROKEN_PROVIDER_MIN_BOARDS` (5) of its boards answered `ok` and parsed to no postings: one company can have nothing open, five cannot. That logs `atsProviderBroken` at error level. 304s are excluded from the count; they carry no postings by design.
- Only a sweep where every poll failed throws, which `scrapeSiteInner` turns into an ordinary site error. One broken vendor must not discard the others' jobs.

## Blacklisted companies are not polled

`selectDueBoards` drops any board whose token resolves to a name in `BLACKLISTED_COMPANIES`. Every posting on such a board is dropped after the fact anyway (`scraperDropBlacklistedCompany`), and the aggregators are the expensive ones: one aggregator's Lever board was large enough to time out the list call on every run.

## The detail handler hands over its facts

The scraper normally resolves the detail handler from the URL, which for these is the vendor's own handler, and those insist on their own DOM (`greenhouse` wants `.job__description`). The `cached` source's `read` returns the facts directly instead, with `postingText` as the text, so no synthetic page is rendered and no vendor handler runs.
