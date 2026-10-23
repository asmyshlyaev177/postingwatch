# ATS vendor boards

A job source that is neither a board nor a search engine: the employer's own
applicant tracking system, read through the public JSON its vendor already
serves the careers page from. No browser, no session, no bot wall, and no
30-result SERP ceiling — a board answers with everything it has open.

Wired in as [`atsHandler`](../handlers/ats.ts) behind the pseudo-URL
`https://ats.local/boards` in the job sites. Nothing navigates there; the
handler declares a `feed` list source, which replaces navigation entirely.

## Discovery is a by-product, not a list to maintain

Every ATS job URL any other site yields names the board it came from —
`jobs.lever.co/<token>/…`, `job-boards.greenhouse.io/<token>/jobs/…`. So
`harvestBoards` reads every URL on record (`GET /api/urls`) each run, registers
what it names (`POST /api/ats/boards`), and the registry grows on its own:
the Google sweep stops being the harvest and becomes the board finder. It
seeded at 735 boards from 13.9k seen URLs on the first run.

[google.ts](../handlers/google.ts) also registers explicitly: `atsBoardsIn` reads the board out of every result and calls `registerBoards`. That is why the vendor `site:` targets stay in the sweep, and why each provider declares its `searchSites`: none of these vendors can enumerate its own customers, so a result naming a board we don't hold is the only route to that employer's postings. A failed registration logs a warning and the sweep goes on, since the next sweep that lists the board registers it.

Measured before 2026-10-23, on the old hand-written target list: across 30 runs Google named 187 boards and was the only source for 169 of them, against 68 named by every other site combined.

The link is still returned and still fetched. Whichever source reserves the URL
first wins and the other skips it, so the overlap costs a browser page load the
direct reader would not have needed, and buys the job on this run rather than
the next sweep.

A URL naming no board registers nothing. `jobs.workable.com/view/<code>`
carries no account.

EU hosts name a board too (probed 2026-10-23): `job-boards.eu.greenhouse.io` boards list on the shared `boards-api.greenhouse.io`, but `api.lever.co` answers 404 for a `jobs.eu.lever.co` account, so those are the `lever-eu` provider, listed on `api.eu.lever.co`.

The registry is the API's `ats_boards` table, reached through `/api/ats/boards`
([client.ts](../client.ts)): `registerBoards` adds only boards not yet on
record, and `recordPolls` replaces the read fields of the boards a sweep
polled. Both are row-level writes, so the Google sweep registering a board while
the ATS sweep spends ~40s polling loses nothing; a board discovered but never
saved would be gone for good, since its job link was never emitted for the URL
record to re-derive.

It is a table of its own, not derived from `urls`, on purpose — that record is
TTL-pruned, so a board found once would be forgotten as soon as its postings
aged out.

Discovery is still the ceiling. The registry holds 234 boards today, and a free
MIT directory of tokens confirmed against the vendors' own APIs carries 7,374
more on Greenhouse and Ashby alone — vendors already read here, so seeding from
it needs no new provider or parser. See [ATS-APIS.md](../../../../ATS-APIS.md).

## What earns a provider entry

A vendor belongs here when **one list call answers with a whole posting** —
body included. That is the premise the rest of this file rests on: the screens
run before a detail page would have been fetched, and the survivors need no
fetch at all.

Twelve vendors qualify. Greenhouse, Lever, Ashby, SmartRecruiters, Workable and
Recruitee were first; Dayforce, Breezy, Teamtailor, Gem, Pinpoint and Personio
were added on 2026-09-15 and are ordinary entries beside them. Personio is the
only one that needed anything new — `format: 'xml'`, which makes the poller
hand `parse` raw text instead of parsed JSON.

Two kinds of vendor are deliberately absent even though their JSON is public
and keyless, and [ATS-APIS.md](../../../../ATS-APIS.md) lists both:

- **Stub lists.** Workday, Rippling, BambooHR, Oracle, Eightfold and Fountain
  return title and location and no body, so each posting costs a second
  request. Workday is the one worth revisiting — 62 URLs on record, ten
  times any other unread vendor — but it needs the `hydrate` path, not this one.
- **Undiscoverable boards.** Manatal publishes no job URL, and a Homerun
  posting sits on the employer's own domain, so no URL ever names the board.
  `jobs.workable.com/view/<code>` fails the same way.

## Workable is read whole, not board by board

Only one of the six publishes a cross-customer search — rechecked 2026-09-15,
the other five 404 every global endpoint tried, as does every one of the 22
other vendors surveyed in [ATS-APIS.md](../../../../ATS-APIS.md) — and Workable's is
live at
`jobs.workable.com/api/v1/jobs`. It takes `query`, `day_range` and `workplace`,
pages 20 at a time through an opaque `pageToken`, and rejects `limit` above 20
with a 400. One pass over the configured terms returned 340 distinct postings
from 59 companies in 14s.

`listAll` on the provider is therefore the whole Workable path, and
`searchGlobally` takes any vendor that answers off the board rotation — 628
boards polled instead of 736, while matching postings went from 68 to 79,
because the search reaches employers the registry has never seen.

A vendor whose search returns nothing, or throws, keeps its boards in the
rotation. The endpoint is undocumented, so the per-board path stays as the
fallback rather than as dead code.

Search results are still screened on title. The vendor matches the body too,
which otherwise turns a React mention in a backend posting into a hit.

## Poll budget: every board, every run

No vendor rate-limits these endpoints except SmartRecruiters, which documents
10 requests a second and 8 concurrent; the provider declares that and `runPool`
paces its pool to it. The other five publish no limit and answered a
40-request burst at 10 concurrent with 200s throughout, at 36-57 requests a
second. So `ATS_BOARDS_PER_RUN` defaults to 0, meaning all of them — a cap is
for bounding transfer, not for staying inside anyone's quota.

What makes that affordable is `If-None-Match`. Greenhouse and Ashby — the two
largest payloads and 60% of the registry — answer 304 with an empty body;
Lever and SmartRecruiters send an ETag and ignore it on the way back, Workable
and Recruitee send none. A measured second sweep: **735 boards in 35s, 438 of
them unchanged, 25,954 postings scanned, 254 matching.**

Greenhouse's list drops `content=true` for the same reason — with it, okta's
board is 4.1MB against 397KB — and the body is hydrated per surviving job, the
way SmartRecruiters already was.

A 404/410 is a definitive miss and counts toward `ATS_BOARD_MAX_MISSES` (5),
after which the board drops out of the rotation. A network error counts for
nothing, so an outage cannot retire the whole registry. A retired board stays
on record rather than being deleted: its URLs are still there, and deleting it
would rediscover and re-poll it forever.

## What the list call already carries

Title, company, location, workplace type, posting date **and the body** — so
the age, keyword and work-type screens all run before a detail page would have
been fetched, and the survivors need no fetch at all. The `cached` detail
source serves what the list already downloaded.

SmartRecruiters is the exception: its list omits the body, so `hydrate` fetches
it per job — for the handful of URLs that survived dedup, not for every posting
on the board.

## Apply-form questions

Many employers ask who may apply only in the form: "Are you legally authorized to work in the U.S.?", "This role is open to candidates in the US or Canada". On 2026-10-15, 39 of 68 forms of passed Greenhouse/Ashby postings asked about work authorization or residence, and 23 named a place the model had not seen ([developer/jobbot-apply-questions-research](../../../../../developer/jobbot-apply-questions-research/README.md)). So the posting is classified with its form.

| Vendor | Keyless source | The employer's own questions |
| --- | --- | --- |
| Greenhouse | `boards-api…/jobs/<id>?questions=true` | `question_<id>` fields; standard fields, uploads, `location_questions` and the EEO `compliance` block are left out |
| Ashby | `POST jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting` (the posting page's own query; the board API has no form) | fields outside `_systemfield_*`, no `File` |
| Recruitee | `<company>.recruitee.com/api/offers/<slug>` → `open_questions` | no `infobox` (a notice) and no `file` |
| Lever | the posting's `/apply` page source, EU host included: each card's template is JSON in a hidden `cards[<id>][baseTemplate]` input | the cards' fields, no `file-upload`; name, contact, links and the EEO survey sit outside the cards |
| Workable | `jobs.workable.com/api/v1/jobs/<view id>/form` for the board, `apply.workable.com/api/v1/jobs/<code>/form` for a careers page | `QA_` (the job's) and `CA_` (the account's) fields, no `file` |
| Jobvite | the posting's `/apply` page source: `applyFields`, one line of JSON in the Angular `preloadedData` script | positive `fieldId`s; Jobvite's own fields are negative and 0 is a divider |

- `APPLY_FORMS` in [apply-forms.ts](./apply-forms.ts) is a table of its own, not a provider field: it reads the vendor's own posting URLs, EU Greenhouse and Recruitee's `/l/<lang>/o/` included, which is wider than `tokenFromUrl`, and Jobvite has no board feed at all. `fetchApplyQuestions` asks for the first of the landed and the listed URL that names a posting, since Greenhouse often redirects to the employer's site.
- No browser and no click. Clicking Apply in the PostingWatch browser (2026-10-15) loaded the same Workable JSON and served the same Lever and Jobvite page source that a plain request gets, and a request also covers this sweep's postings, which never open a tab (on 2026-10-15, 73 of the 178 Lever and Workable postings classified in 30 days came from it).
- A form is asked on the posting's own origin (Greenhouse's on `boards-api` beside it), and a `.localhost` suffix reads as the vendor's host, so the e2e suite serves every vendor itself ([tests/e2e/apply-forms.test.ts](../../../../tests/e2e/apply-forms.test.ts)) and never reaches one.
- `withApplyForm` in [scraper.ts](../scraper.ts) asks once per posting, for every detail source, so a vendor link from Google or any board gets its form too, not only this sweep's. It skips walls, empty loads and handler skips. Postings core then drops on a free check cost the request too.
- Every posting now waits on a request, so the form has its own 5 s timeout and this sweep's postings run `FETCH_WORKERS` at a time (they ran one by one, having nothing to wait on).
- Fails open: a vendor error or a closed posting leaves `applyQuestions` unset, logged as `atsApplyFormFailed` at warn, and the posting is classified on its text as before. Every form that answers logs `atsApplyFormRead` at debug (vendor, posting, request, question count, ms), so the run's log file shows which postings had a form and which held none of the employer's own questions. A form is cut to `APPLY_FORM_LIMITS` (25 questions, 2,000-char labels) before it is sent, since the API refuses more and a refusal would lose the posting.
- A plain Yes/No option list is dropped; it says nothing the question does not.
- A copy found later through a vendor does not reopen a settled verdict: a LinkedIn copy that passed first stays passed, and the vendor copy merges into it unread.
- Not read: SmartRecruiters asks its screening questions only after the applicant's details are posted (its `/assessment` call answers 404 before that, checked in the browser 2026-10-15); LinkedIn Easy Apply, Workday and iCIMS need an account.

## The age window decides almost everything here

These boards list what is open, not what was posted, so the age window is the
one setting that decides the yield. Over 200 real boards, 19,230 postings
carried 346 frontend title matches, of which:

| Window | Matches |
| --- | --- |
| 2 days | 11 |
| 7 days | 36 |
| 14 days | 83 |
| 30 days | 137 |
| unbounded | 346 |

`MAX_AGE_DAYS` governs it, the same as every other source. It was 2, which is
why the first ats-only run read 4,695 postings and matched nothing.

Two halves enforce it and only one is obvious: `withinAgeWindow` screens the
list, and `classifyCandidate` re-checks age afterwards through
`scraperDropAge`. Widening one without the other changes nothing.

## When the reader breaks

The failure mode that matters is silent: a vendor changes its payload shape,
every board still answers 200, and the sweep reports a healthy zero. So
`reportSweepHealth` calls a vendor broken when at least
`BROKEN_PROVIDER_MIN_BOARDS` (5) of its boards answered `ok` and parsed to no
postings at all — one company can have nothing open, five cannot. That logs
`atsProviderBroken` at error level.

304s are excluded from that count: they carry no postings by design.

Only a sweep where every single poll failed throws, which `scrapeSiteInner`
turns into an ordinary site error. One broken vendor must not discard the other
five's jobs.

## Blacklisted companies are not polled

`selectDueBoards` drops any board whose token resolves to a name in
`BLACKLISTED_COMPANIES`. Every posting on such a board is thrown away after the
fact anyway, and the aggregators are the expensive ones: jobgether's Lever board
was large enough to time out the list call on every run, having already been
landing as `scraperDropBlacklistedCompany` for every posting it returned.

## Two things that bit

- **A URL shape per posting is not free.** Greenhouse's `absolute_url` points
  at the employer's own careers page and Recruitee's `careers_url` at a custom
  domain, both of which the Google sweep also finds under the vendor URL. Both
  providers rebuild the canonical board URL instead, so dedup keys match across
  sources.
- **The handler that serves the content hands over its facts.** The scraper
  normally resolves the detail handler from the URL, which for these is the
  vendor's own handler — and those insist on their own DOM (`greenhouse` wants
  `.job__description`). Until 2026-10-09 the handler rendered a synthetic page
  with a `JobPosting` JSON-LD and three stub hooks ignored it to read the payload;
  the `cached` source's `read` now returns the facts directly. `postingText`
  still builds the text a browser fetch would have read, so a job found here and
  through Google fingerprints identically for the simhash deduper
  ([ats.test.ts](../../tests/handlers/ats.test.ts) pins the exact string).
- **The work type and the place come from the payload too.** A rendered page's JSON-LD could say remote and nothing else. Until 2026-10-03 `atsHandler` carried neither fact, so no posting from this sweep did either, and hybrid postings in Hamburg and Berlin passed with the place rules never applied.
- **Vendor flags that look like a work type are not one.** Ashby's `isRemote` and Breezy's `is_remote` are set on hybrid postings too (37 of 37 and 15 of 16, 2026-10-03), so only `workplaceType` and `remote_details.value` count. Workable's `telecommuting` is true for remote only (33 of 33), and its false covers on-site and hybrid alike.
- **SmartRecruiters has no on-site flag**: both flags false is on-site, as its pages' `workplaceType` says (29 of 29 across 6 boards, 2026-10-03). Greenhouse has no work-type field, so its place's own Remote or Hybrid words decide, as on its board pages.

Workable's `jobs.workable.com/view/<code>` URLs name no account and so discover
nothing; only the `apply.workable.com/<account>/j/<code>` shape does.
