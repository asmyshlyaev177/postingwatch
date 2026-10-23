# Site handlers

One handler per job board, registered by hostname in [index.ts](./index.ts);
`getHandler()` falls back to `genericHandler`. The hook list and the order the
scraper calls them in is [types.ts](./types.ts) — this file holds the reasons a
hook exists and the per-board quirks that are not visible from the markup.

## The two sources

A handler names where its links come from (`listSource`) and how a listed posting is read (`detailSource`); the scraper runs each through one lookup ([../list-source.ts](../list-source.ts), `DETAIL_RUNNERS` in [../scraper.ts](../scraper.ts)) and never infers a source from which hooks exist. Omitting either means the default.

| `listSource.kind` | What runs | Who |
| --- | --- | --- |
| `page` (default) | navigate, `applyFilters`, then `parseListPageLinks` over the served HTML; no parser means no links | every board whose links are in the markup |
| `interactive` | navigate, then `extract(ctx)` drives the live tab; `isStreaming` hands links out per result page through `ctx.emitLinks` | linkedin (both searches), levels.fyi, workday, wttj, google (streaming) |
| `feed` | `fetchLinks()` in Node, no browser; an empty feed ends the site without `linkStats`, so site health is left alone | ats |

| `detailSource.kind` | What runs | Who |
| --- | --- | --- |
| `browser` (default) | a main-browser tab under the handler's readiness profile, then the parse hooks | most boards |
| `http` | plain HTTPS, then the same parse hooks | landing.jobs, nodesk, nofluffjobs, arbeitnow |
| `cached` | `read(url)` returns the posting's facts from what the list call carried; handler health counts every field as answered | ats |
| `none` | one entry per unseen URL titled by `entryTitle`, no fetch, no classification, no `linkStats` | wttj |


## Why these hooks exist

- **`parseListPageLinks` over an interactive `extract`.** The first is unit-testable
  against a saved fixture; the second needs a live browser. Prefer it wherever
  the links are in the served HTML.
- **`shouldSkipDetail` derives its text through cheerio**, scoped to a selector.
  Matching the whole page false-positives on description prose.
- **`workTypeSkipUnknown`** is for boards that always display the arrangement
  (LinkedIn), where a missing badge is suspicious rather than unknown.
- **`maxFetchWorkers: 1`** is for sites that throttle one session's concurrent
  requests — levels.fyi silently drops `/v1/job/<id>` when several tabs open together,
  and arc.dev answers three tabs with HTTP 429 within five postings (2026-09-23).
- **`networkIdleTimeoutMs`** exists because LinkedIn holds long-poll connections
  open past render, so the default 8s fires before the description hydrates.
- **`waitForDetailContent` never falls back to `<body>` from a handler's own
  selectors.** An SPA's body holds its inline script text, which clears any length
  floor while the page still reads "Loading...": arc.dev lost 31 of 42 postings
  that way (2026-09-23). Only the default gate lists `body`, and last.
- **`useSearchBrowser`** keeps search-engine sweeps on the throwaway profile:
  automated queries can flag the *account*, not just the IP. Detail pages go back
  to the main browser, which carries the user's other sessions.
- **`perDomainDetailFetch`** is for aggregators only. A Google result spans many
  boards, so each URL needs the profile of the handler matching it rather than
  the list handler's.
- **`isStreaming`** on an interactive source overlaps main-browser detail fetching with the search
  browser's later boards. The scraper dedups across boards, so the overlap is safe.
- **`clearSessionBeforeFetch`** is scoped to the target's registrable domain so
  other sites' logins survive. Never set it on a handler that needs a session.
- **`requiredFields`** lists only fields the board shows on every posting page: a miss logs a warning per page and 8 over 2 runs flag markup drift (rule in [core/health/CLAUDE.md](../../../core/src/health/CLAUDE.md)). The 2026-10-03 lists took fields on 97%+ of a handler's loaded pages in the store (10+ pages, outside the Indeed and workatastartup breakages) whose hook had not changed that day; anything else stays optional, watched on a longer streak.
- **`name`** is the file's name and keys the handler's drift record, so renaming a handler starts its streaks over.

## The work-type ladder

A confirmed work type outranks the LLM on the in-person question, so the rungs
are ordered by how much they have earned that:

1. **A site-specific badge selector.** Best, where the board has a stable one.
2. **`parseWorkTypesJsonLd`.** Reads a structured field and only ever *confirms*
   remote — schema.org defines `TELECOMMUTE` and nothing else, so a posting
   without it is unknown rather than a guess. Not on Ashby or Workable, which mark hybrid postings `TELECOMMUTE` too; Indeed, Recruitee, nofluffjobs and jaabz mark remote ones only (checked 2026-10-03).
3. **`parseWorkTypesGeneric`.** A text scan, and the weakest: on a board whose
   chrome reads "Remote Jobs" it calls every posting remote, "Head of
   Engineering (Berlin, hybrid)" included. Only for boards with no badge at all. It read every Wellfound posting as remote off its "Remote Work Policy" label, and every jaabz posting off the nav's "Remote" link, so neither uses it now.

An empty list defers to `workTypeSkipUnknown`.

Boards with no work-type field (Greenhouse, Jobvite) read "Remote" or "Hybrid" where employers type it, into the location (`workTypeFromLocationText`); a plain place, or both words, stays unknown (decided 2026-10-03). "Anywhere" counts as "Remote" (decided 2026-10-12, after "Anywhere; Europe" on a remote-filtered my.greenhouse.io search read as unknown).

A posting carries every arrangement its board states (`parseWorkTypes`, decided 2026-10-03): Wellfound "Onsite or remote" is on-site and remote and "In office - WFH flexibility" hybrid and on-site (Alex's reading), Built In "In-Office or Remote" both, and a YC location lists offices and a "Remote (…)" entry. A board stating one arrangement wraps its reader in `singleWorkType`.

## Boards that need a browser, and why

| Board | Reason |
| --- | --- |
| devjobs.at | Vercel bot checkpoint — a plain fetch gets a 429 "Vercel Security Checkpoint" |
| wellfound | DataDome captcha on unauthenticated traffic; the HTML is usually the captcha iframe |
| linkedin (guest) | Unauthenticated bulk fetches are throttled into empty/challenge bodies |
| ziprecruiter.ie | Cloudflare answers a plain fetch with its 403 "Just a moment..." challenge, which the browser passes by itself |

Everything else with a server-rendered JSON-LD body declares the `http` detail source and
skips CDP entirely: landing.jobs, nodesk, nofluffjobs, arbeitnow.

## Per-board quirks

- **4dayweek** — since its redesign the header chip reads "\<arrangement\> · \<place\>" ("Remote · USA"), giving both facts; the old sidebar "Location" block is only a fallback. Its own board is off the job sites, and its postings arrive through remotefrontendjobs' feed.
- **arc.dev** — the detail dialog has two columns. `#tab-job-details` is the
  employer's posting; `.details` is Arc's own summary, whose "Not open to
  candidates in \<your country\>" line is derived from the ticked regions and so
  appears on globally-hired roles too. The classifiers read it as a statement
  about the applicant, and a worldwide role came back scored as if it named Georgia.
  The dashboard renders that column 1.3-1.6 s after navigation, behind a shell
  reading "Loading..." and then the nav, so the readiness gate waits on it. A 429
  from its API leaves the page that shell for good, which no wait fixes; one tab
  at a time drew none in 12 postings.
- **ashby** — the work type is read only off the rendered left pane's "Location Type" row (`.ashby-job-posting-left-pane`; the section classes are hashed). The JSON-LD leaves on-site unmarked and marks hybrid `TELECOMMUTE`, so it gets no rung. Before the row was read, 4 of the 10 Ashby postings the Google sweep passed were on-site or hybrid outside the allowed places, Laelaps in Zürich among them (Ashby's posting API, checked 2026-10-03).
- **builtin** — the sticky bar's Apply button is matched on
  `aria-label="Not Eligible"`, not visible text, so a description mentioning
  "not eligible" stays out of it. No parent scope: the server ships the button
  inside an Alpine `<template x-if>`, which cheerio's `.find()` cannot reach.
  Location sits beside a `fa-location-dot` icon; the grandparent block keeps
  "Hiring Remotely in Prague, CZE" whole. HQ rows use `fa-map-location-dot`.
- **devjobs.at** — "Arbeitsmodell" lists every model offered, and remote wins if
  present. No text fallback: a confirmed work type outranks the LLM, so a guess
  is worse than unknown.
- **dice** — prints a glued "Full TimeOn-site" badge in the header even on fully remote listings, which the isRemote classifier over-trusts into dropping the role, so no work type is read. The badge exists only in the header, never in the JSON-LD, so the generic JSON-LD parser is used whole, the address included.
- **greenhouse** — `my.greenhouse.io/jobs/<company>/<id>` is an SPA route with no
  description markup at all, behind the account session. It is rewritten to
  `job-boards.greenhouse.io`, which serves the same posting publicly. Those pages
  ship no JSON-LD, so company comes off `<title>` ("Job Application for \<Title\>
  at \<Company\>") — `companyFromTitle` only splits on `" | "`, so without parsing
  it here the (company, title) cross-listing dedup would silently never fire.
- **indeed** — React Native Web markup since 2026-09-20: every class hashed, no
  `#jobDescriptionText`, no location `data-testid`. The selector matched nothing
  for 3 days while JSON-LD carried the same description word for word, so JSON-LD
  is read first and the rendered block only for a page without it. All four
  searches share `/jobs`; why that matters is in [../CLAUDE.md](../CLAUDE.md). The work type is the "Hybrid work" badge, matched on its whole text, else JSON-LD `TELECOMMUTE`, which Indeed sets on fully remote postings only (3 hybrids checked, 2026-10-03).
- **jaabz** — the work type is the posting's own `.remote-inline` badge in the hero; the nav links "Remote" on every page.
- **landing.jobs** — no `parseLocation`: a global-remote posting lists ~250
  countries under `applicantLocationRequirements`, and the generic extractor
  would report whichever sorts first ("Aruba").
- **levels.fyi** — job ids are base36 (`?jobId=0onkt9m5fluck`) since 2026-09-21,
  long digit strings before that. The digits-only rule that predated the switch
  dropped every link the board served, and `jobIdKey` in `core/src/url.ts` held
  the same assumption. The id is opaque, so only a length floor rejects nav junk.
- **lever** — `.posting-headline .posting-categories` holds the place (`.location`) and the arrangement (`.workplaceTypes`). Some postings show the board's "All" filter label as the place (the saved fixture does), which reads as unknown; 136 of 136 store rows named a real place on 2026-10-03. The JSON-LD can fall past the extraction size cap on long pages, so title and description fall back to Lever's stable DOM classes and company to the URL's first path segment.
- **nodesk** — job and category pages share the `/remote-jobs/` namespace, so
  links come off the job cards (an `<li>` holding both the title link and a
  `/remote-companies/` profile link) rather than a path match.
- **nofluffjobs** — the posting splits across `#posting-description`,
  `-requirements`, `-tasks` and `-specs`, and the JSON-LD description carries only
  the first. Localized variants (`/pl/job/…`) are one posting in another UI
  language and normalize to `/job/<slug>`.
- **onlyfrontendjobs** — reached through the Google sweep; before its handler (2026-10-19) most stored postings had no date or company, so old ones passed the age gate and cross-listings went unmatched. New postings carry a JSON-LD `JobPosting`; on 2026-10-19 the ones without it were from 09-30, and their header label read a capped "14 days ago", which is the date the handler takes. The exact date is a `postedAt` in the Next.js flight data, but both detail readers strip every non-JSON-LD script, so the handler does not read it. The company is the `/companies/` link right after the `h1`; the cards link other companies. Apply reads `disabled` on a logged-out fetch, so it is no closed signal.
- **remotefrontendjobs** — its own `/<cuid>-<slug>` pages are stubs under 900
  characters with no description. The feed at `/api/jobs` still carries the source
  URL per job in a `link` field; the rendered markup does not, because those URLs
  live only in the App Router flight payload and `pageExtractor` strips every
  `<script>` before a handler sees the HTML.
- **techtree** — the generic JSON-LD parser sees nothing once scripts are
  stripped, so location comes off the first chip carrying the rendered label class.
- **wellfound** — the work type is the "Remote Work Policy" field: "Remote only" is remote and "In office" on-site. "Onsite or remote" and "In office - WFH flexibility" stay unknown until postings can carry several work types, and so do postings showing "Hires remotely in" with no policy field.
- **weworkremotely** — `/remote-jobs/` is also the nav's namespace
  (`find-your-plan`, `post-a-remote-job`), so the readiness selector excludes
  both; matching them reported a ready listing on a category holding no jobs.
  The front-end category is one such: WWR still links it but has not populated
  it since at least 2026-08-24 (0 jobs in the HTML and its RSS, against 43 in
  full-stack), which is why the default job sites watch full-stack instead.
- **workable** — one posting is served on two hosts with unrelated markup
  (`apply.workable.com` careers page, `jobs.workable.com` board) and a Google
  sweep surfaces both. Every field reads JSON-LD first because it is the only
  source the two render identically, so the simhash deduper sees one job. Both
  hosts split the body across sibling sections: taking only the first yielded 41%
  of the body on the board and nothing on the careers page, which is what let
  duplicates through. `company-description-parsed-html` is deliberately excluded —
  that blurb repeats verbatim across every posting. The work type has no JSON-LD fallback: hybrid postings carry `TELECOMMUTE` too.
  `jobs.workable.com/jobs/<uuid>` is Workable's Markdown feed for agents, text/markdown with or without `.md`; reactjobs.io started linking it in 2026-10 and six postings were stored and notified as that text, every field unparsed. `workablePostingPage` rewrites it to `/view/<uuid>` in `uniquePostingUrls`, before the claim.
- **workatastartup** — every field but the title comes from the Inertia page
  object in the root's `data-page` attribute, not the markup. The 2026-09-25
  redesign (`JobDetailV2Page`) kept those props and replaced every element the
  old selectors read: no `.prose`, no company anchor in the `h1`, and the only
  `span.inline-flex` chips left were skills, so "Google Cloud" became the
  location. Every posting fetched on 2026-09-25 and 26 was dropped for work type
  with no description. `companyFromTitle` cannot get the company (the title
  joins with `" at "`, not `" | "`) and the cross-listing dedup needs it. The
  description is the company blurb, the role and the stack, with location,
  commitment, visa and experience in front: the blurb alone let three
  non-engineering roles pass (2026-09-22), and `US citizen/visa only` is stated
  nowhere in the prose. The `/companies` directory needs the PostingWatch browser's
  workatastartup login. A lapsed one redirects it to `/`, whose featured jobs
  read as a healthy list, so from about 2026-09-23 the fetcher read those
  instead of the filtered search. `isAuthRedirect` reports that redirect as a
  login wall since 2026-09-27. The public `/jobs` page is no substitute: it
  ignores the directory's remote, role-type and visa filters.
- **whoishiring** — a map app (MapLibre) that renders nothing without WebGL (see the Stealth notes in `../CLAUDE.md`). Its whole page is drawn by a bundle Cloudflare's Rocket Loader starts after the load event, so a stalled bundle passes the 5 s network wait and the list reads 0 chars (1 run of 23 by 2026-10-15). An empty list page is therefore loaded once more (`pageBatches` in [../list-source.ts](../list-source.ts)), and a stalled wait names its pending requests. A tab without focus emulation draws no results at all, which is why a probe must use the fetcher's own tab setup (`installStealth`). A posting's page lists jobs with the linked one first; only that header and `.ItemDescription` belong to the posting, and "Remote" is a badge in the header's `.attrs` (markup of 2026-10-03).
- **ycombinator** — postings live at `/companies/<slug>/jobs/<id>`, outside the `/jobs` listings, so the registry matches both. The chip row after `h1.ycdc-section-title` is spans separated by `mx-2` spans; the last non-separator span is the location, and the work type follows workatastartup's rule on that same YC location (`workTypesOfYcLocation`).
- **ziprecruiter.ie** — server-rendered `/jobs/<id>-<slug>` cards, and on every posting page a JSON-LD `JobPosting` whose text the rendered `.job-body` repeats word for word (24 of 24 pages, 2026-10-16). ziprecruiter.com is another app, so the registry matches the Irish host only. One feed (References `490_…`) can file a job title before the employer, most often another posting's, "\<title\> @ \<Company\>": 29 of the 96 postings on five list pages read that day, from 11 employers. So the company is the part after the last " @ ", since the blacklist, the dashboard, the digest and the ghost check's sibling rule read it, and nothing after it reads as no company. No work type: the Workplace facet files every posting under On Site (2,469 of 2,469 for "remote", "(Remote)" titles among them), `remote=remote` and `remote=hybrid` list nothing, and the JSON-LD has no `jobLocationType`. A search lists by Best Match unless the URL says `sort=published_at`, and a run reads its first page (20 cards) only, so the job-site line carries the sort. 24 detail pages at three tabs drew no Cloudflare wall.

## The Google sweep

Google queries per ATS domain and per self-hosted career path, scraping the organic result links — direct ATS detail-page URLs their own handlers parse. Board discovery is the other half of its job; see [../ats/CLAUDE.md](../ats/CLAUDE.md). Measurements below are from 2026-10-23 unless dated otherwise.

- **Live sweep, 2026-10-23** (fetch-20261023-153408.log): 55 pages, 361 links, 193 new, 9 rotations, 5 walls. Page 1 of every established ATS target was 100% known; Workday and `*/jobs/*` hit the 9-page cap with 8-10 new links on page 9; recruitee, breezy and iCIMS returned 0 in the body pass, which then used only the configured spellings, while their title pass found 3-8.
- **Two passes, title then body.** The title pass runs on every target, the body pass on vendor targets only.
- **`intitle:` makes every result on-keyword** and is what keeps the path-wildcard targets (`*/jobs/*`) from returning listing pages ("Browse jobs"); that is why wildcards get no body pass.
- **The body pass still finds postings with a generic title** ("Software Engineer II") and pays off only on ATS hosts. It runs second, so the title pass's finds read as repeats and stop its paging early.
- **Both passes add the spaced spelling** of Frontend, Backend and Fullstack ("Front End"), from `compoundSpellings` in core's search-match.ts, the same table the ATS title gate and the ghost check's title key read. Google reads a hyphen inside a quoted phrase as a space, so it also finds "Front-End". With `GOOGLE_SEARCH_MATCH=all` a title's spellings stay OR'd and the titles are ANDed.
- **Vendor targets come from the readers' `searchSites`** in [../ats/providers.ts](../ats/providers.ts), plus iCIMS and Workday, which have no reader, so a new reader is searched without touching this handler. A site under another target's site (jobs.eu.lever.co under lever.co) is left to that broader query.
- **Dropped on measurement (25 runs, 2026-10-21 to 23):** jobvite.com, workforcenow.adp.com, myjobs.adp.com, rippling.com, rippling-ats.com and `*/openings/*` returned under 6 links a query and 0-8 new URLs in all, mostly reddit and pypi padding; `*/join-us/*` returned spam hosts (32 rows each from two of them, 0 passed); workable.com's 424 rows passed 4 and the global Workable search already reads it whole.
- **Added:** teamtailor, pinpoint, personio, gem and dayforce have feed readers in [../ats/](../ats/) but no target named their boards, so none was ever discovered; a `site:` query is the only discovery route a vendor has.
- **Ten results a page, and `num=100` no longer works.** Lever alone had 55 distinct results in the 3-day window across 11+ pages, and pages repeat results, so a page count is the wrong stop.
- **Stop rule:** a query ends after two pages in a row bring no new link, not one, because a known-only page 1 said nothing of page 2 in the live sweep above. The page cap of 15 is Alex's (2026-10-23), from the two targets still 80-100% new at page 9.
- **A link is new by the key the store records its posting under** (`readPostingLink` in [../posting-link.ts](../posting-link.ts), checked against `knownUrls()`, read once per sweep), so the sweep and the scraper agree: an `/apply` link whose posting is stored is known, and a blacklisted or file link is neither new nor handed on.
- **Paging is the `#pnnext` click only**, after a skim to the bottom. A direct `start=` load is the load-then-jump Google flags, so a missing or unclickable Next ends the query. The next page is read only once `location.href` has changed, because the click returns before the navigation commits.
- **`GOOGLE_EXCLUDED_COMPANIES`** (default Jobgether, which `BLACKLISTED_COMPANIES` also lists by default: a junk board, Alex 2026-10-23) adds `-"<name>"` to every query. Jobgether held ~93 of lever's 120 results; Clera and EPAM do the same on Ashby and careers pages.
- **Google reads at most 32 words per query**, so `BLACKLISTED_COMPANIES` cannot go into the query whole; only the names that flood result pages belong in the exclusion list. A query past the limit loses its exclusions, then its spaced spellings, never `site:`, `after:` or a keyword, and the sweep logs `googleQueryTrimmed` once.
- **Neither Google list takes a double quote.** Google has no escape inside a quoted phrase, and a stray quote drops the `after:` bound, so the settings schema refuses one.
- **`googleSweepDone` is logged only when every query ran.** A wall no profile got past, or a failed rotation, ends the sweep without it, and the e2e suite reads it as proof the sweep was not cut short.
- **One Google line runs the whole sweep.** The scraper drops any further Google line before scheduling and names it in a warning, so a duplicate left from the old per-keyword catalog costs nothing; `serialEntries` keeps a Google line off the search browser while another is on it.
- **The first query is not loaded twice.** The scraper lands on `resolveUrl()`, the first target's title-pass page 1; the sweep reads that page when its `q` matches, since Google rewrites the other parameters.
- **Profile rotation counts SERP page loads**, checked between queries and never after the last one.
- **A profile can be soft-blocked: Google answers every query "did not match any documents", with no captcha**, so `BLOCKED_JS` sees nothing. In fetch-20261023-161229.log google-profile-8 read 0 links on all 8 of its queries, `*/jobs/*` among them, which had filled 9 pages an hour before on profile 4; the same profile read nothing in its first 52 s of that morning's run (fetch-20261023-082954.log, which has no per-page lines). So a page reads as `results`, `empty` (that text, or a results box with no result link) or `blocked` (the wall), and the page line (`googlePage`, `googleLink`) names the profile.
- **Two empty page 1s in a row on one profile rotate to the next**, which reads both queries again; a query empty on two profiles in a row is Google's answer and is not read a third time. A later page that comes back empty ends its query and does not count. Without a pool (`SEARCH_PROFILE_COUNT=1`) the sweep logs `googleSoftBlock` and reads on.
- **A wall that outlasts the solver and the manual timeout rotates too** (profile 6 outlasted the 60 s in the same run and the sweep stopped with its remaining queries unread). The next profile reads the query again from page 1, and the pages read before the wall do not count toward the two-known-pages stop. Without a pool the sweep stops, as before.
- **Those rotations share a budget of one per pool profile per sweep** (`searchProfileDirs.length`), so a Google-wide outage cannot rotate forever. Once it is spent a soft block is logged and read past, and a held wall stops the sweep. The periodic rotation above is not counted.
- **Results are wrapped in `/goto?url=<blob>` since 2026-09**, and the blob is encrypted server-side — the target is readable only from the 302's `Location`. The page cannot read it (a cross-origin fetch gives an opaque redirect), so the resolve happens in Node, cookieless, one request per unique wrapper. Successes are cached for the run; a failure is not, so the next sweep retries it.
- **No `humanInput`.** Real wheel and click input trips `/sorry` less often, but it only reaches a _selected_ tab, and selecting one throws the browser window in front of whatever the user is doing, every run. `HUMAN_INPUT=1` trades the interruption back for the lower wall rate.
- **A `/sorry` wall is not fatal.** The search browser is headful, so the sweep waits out the manual timeout for a human to clear it, then rotates if it is still up. Later queries re-hit `/sorry`, which is why handlers notify through `ctx.alertChallenge` rather than the initial-navigation path.
- **`ctx.solveChallenge()` gets first refusal, and `BLOCKED_JS` still decides.** The sweep reads its page through `ctx.evaluate`, with no tab client to hand the shared `readPageSignals`, so the handler checks the wall itself. That check is what confirms a solved wall; the solver's return value only says a widget was clicked. After a click it polls for the 15 s the first-load path allows before waking anyone: a single look at 2 s woke the user 7 times for walls that lifted 6-11 s later (2026-09-21/22).
- **`GOOGLE_SEARCH_URL`** points the sweep at the e2e suite's search page and `/sorry` wall. Nothing else sets it.

## Apply-form links are read as their posting

`uniquePostingUrls` in [../scraper.ts](../scraper.ts) passes every listed link through `unwrapApplyForm` ([apply-form.ts](./apply-form.ts)) before the API claims it, so `…/position-123/apply` is claimed, fetched and submitted as `…/position-123`.

- **Why before the claim.** A form page shows the form, and the keyword gate reads the page text. On 2026-09-29 the store held 155 apply-step URLs: 74 postings had been judged on their form alone (41 dropped for no keywords, 6 as not a job), and 19 postings listed beside their form had a second row.
- **Where they come from.** 95 of the 96 rows that listed a form came from the Google sweep, one from remotefrontendjobs' feed. None landed on a form by redirect.
- **The routes**, all read off the store and the fetch logs: `/apply` and `/application` (Workable, Lever, Ashby, Workday, Breezy), Workday's `/apply/applyManually`, `/apply/useMyLastApplication` and `/apply/autofillWithResume`, Recruitee's `/c/new`, and iCIMS's `/job/login`.
- **Only a trailing step is cut, and two path segments must remain.** JazzHR serves its postings under `/apply/<id>/<slug>`, and `<co>.applytojob.com/apply/` is a board root. No posting among the 18k URLs in the store and the logs ends in one of these steps.
- **The trailing slash stays as listed.** Ashby, Lever, Workday, Breezy, Recruitee and iCIMS postings never carry one and Workable's do, so the slash the old rule added to every posting kept a form from matching its own posting.
- **It replaced a retry** that fetched the posting only when the form came back empty. Every retry in the logs (6 postings) was Workable's: Workday, Lever and Breezy render their forms, which were then classified as postings.
- Each unwrap logs `scraperReadAsPosting` at debug; the first live run after the change (2026-09-29 20:16) logged 13.
- **The store holds no form rows.** On 2026-09-29 the 86 jobs judged on a form (84 dropped, 2 passed) and every other form URL row were deleted, so a relisted posting is judged fresh instead of simhash-merging into its form's verdict.

## LinkedIn

The rules read off a posting's text are `@postingwatch/core/linkedin-rules`, shared
with the extension's pane reader: the work-type badge, the skip reason (closed,
applicant counts, a repost's count ignored), the relative and `Posted` dates,
and the description selectors. Before 2026-10-09 each was typed twice, and the
handler's logged-in description selector missed LinkedIn's 2026-10-06 rename of
`data-sdui-component` to `componentkey`, which only the extension knew.

The largest handler, and the only one with three entry points: the authenticated
search, the public guest search, and a detail-only handler used when another
board's result resolves to a LinkedIn URL.

- **Only the canonical URL — country subdomain AND slug, as the cards link it —
  serves a JobPosting JSON-LD.** Checked 2026-09-04 across three jobs:
  `uk.linkedin.com/jobs/view/frontend-developer-at-noir-4463377776` carries one,
  while `www.linkedin.com/jobs/view/<id>`, `www` + slug, and `uk`/`ie`/`ca`/`in`
  + bare id all return zero. Rebuilding a bare-id URL therefore throws away the
  exact `datePosted`, `validThrough` and clean company name.
- **`<title>` has three shapes**, all ending in a LinkedIn trailer:
  `"Title | Company | LinkedIn"` (browser), `"Company hiring Title in Location |
  LinkedIn"` (static HTTP), `"Title at Company — Location | LinkedIn Jobs"`
  (guest HTTP). Pinned by [linkedin.test.ts](../../tests/handlers/linkedin.test.ts).
- **A guest posting's company is the header's first `.topcard__flavor`**, plain text when the company has no LinkedIn page and in any language. `<title>` misses both of those (`"Title en Company — Chile | Empleos de LinkedIn"`). Checked 2026-10-11: 10 of 12 recent company-less rows read a company there, and the other 2 hit the sign-in wall on the re-read. The fetcher opens the slug URL the card links (`/jobs/view/<slug>-<id>`), so a test passing a bare-id URL misses what a fetch sees.
- **A hiring platform's posting names its poster only in the hiring line.** Jobgether, Wiraa, TalentHop and Torentify posts have no `/company/` link and no company in `<title>`, so `parseDetailPage` falls back to "See who X has hired for this role". On 2026-10-09 the store held 573 LinkedIn rows with no company, 422 with that line and 127 of them sent, and the blacklist gate reads nothing from a missing name.
- **Work type is read off badges, never `parseWorkTypesGeneric`.** SDUI pages have
  hashed classes and no `<h1>`, so no stable selector reaches the badge — it is
  found by scanning leaf spans whose whole text is the work type. The generic
  text scan is wrong here: it matches "remote" out of titles and descriptions.
  JSON-LD is different, because it reads a structured field and only ever
  confirms remote.
- **A guest wall is LinkedIn's rate limit, one request at a time.** It answers 429 (999 under parallel tabs) and moves the page to `/authwall` or the homepage, and the next request reads normally. A kept guest session is walled after ~10 pages, a wiped one read 60 of 60 at 2-3 s apart (developer/jobbot-linkedin-wall-research, 2026-10-14). Hence the session wipe and one tab on every LinkedIn page, the search's retries 5, 10 and 30 s later (`listWallRetryDelaysMs`), and the recheck reading on past a single wall.
- **The guest search loads in batches on a real scroll event.** Jumping to
  `document.body.scrollHeight` does not fire the XHR — parked at the bottom
  nothing scrolls again and the list stalls at ~60 — so the sweep steps down in
  chunks and clicks "See more jobs" each pass, which grows the list past 160.
- **No `parseListPageLinks` on the public search handler, deliberately.** An
  `interactive` source's links are what `extract` returned; `parseListPageLinks`
  is read only by the `page` source, so adding one here would be dead code that
  reads as if it fed the sweep.
- **Sidebar cards share the selected job's markup**, so anything read from a
  detail page must be scoped to the card whose href carries the current job id.

## Detail metadata: JSON-LD → OG tags → DOM

`parseDetailPage` should source title/company/date in this order:

1. **JSON-LD** — `parseDetailPageGeneric(html)` ([detail-page.ts](./detail-page.ts))
   reads the `JobPosting` structured data most boards embed. Cleanest when present.
2. **OpenGraph / `<title>`** — when a site ships no JSON-LD (workatastartup),
   recover the title from `<meta property="og:title">`, falling back to
   `<title>`. The browser's `htmlExtractor` deliberately prepends `<title>`,
   `og:title` and head JSON-LD to the body HTML ([detail-pool.ts](../detail-pool.ts)) so
   these are available even though only body HTML is otherwise passed. og:title
   is almost always `"<Title> | <Site Name>"` (LinkedIn: `"Title | Company |
   LinkedIn"`), so **split on `" | "`** and take the relevant part — the shared
   mechanism in [generic.ts](./generic.ts), [linkedin.ts](./linkedin.ts) and
   [workatastartup.ts](./workatastartup.ts). cheerio decodes entities and ignores
   attribute order, so `&#39;` and `content`-before-`property` both parse fine.
3. **Scoped DOM selectors** — site-specific anchors or spans for anything OG
   does not carry. A board's own page data ranks above them where it exists:
   workatastartup's Inertia `data-page` props outlived a redesign that broke
   every selector its handler had.

**A description is markdown.** Take it through `extractDescription`,
`extractDescriptionSections`, `extractProseBlock`, `descriptionMarkdown` or
`markdownOf`; `.text()` flattens its paragraphs and lists into one line.

**`og:description` is usually truncated (~160 chars)** — prefer a full in-page
selector (`.prose`, `main`) via `extractDescription`, and use og:description
only as a last resort. If `parseDetailPage` returns no `company`, the scraper
falls back to `companyFromTitle` (`@postingwatch/core/utils`), which splits on `" | "`
and not on `" at "` — so a `"Role at Company"` title (workatastartup) yields no
company and silently skips the `(company, title)` cross-listing dedup unless the
handler parses company itself.

## `ExtractContext`

Passed to `applyFilters` and an interactive source's `extract`: `evaluate(expr)`,
`sleep(ms)`, `waitMs`, plus three helpers built on `evaluate` —
`type(selector, text)`, `click(selector)`, `waitFor(selector, timeoutMs=10000)`.
Prefer the helpers over hand-rolled `evaluate` strings; handlers stay readable.

For a challenge hit mid-sweep there are two more: `alertChallenge(message)`
fronts the tab and notifies, and `solveChallenge()` clicks the widget through
SeleniumBase under `BOT_BYPASS_MODE=auto`, false in every other mode. A `true`
return means it clicked, not that the wall lifted, so the handler's own check
decides — see [google.ts](./google.ts) `waitForWallCleared` and the solver notes
in [../CLAUDE.md](../CLAUDE.md).

## Sources that need no page at all

A handler may declare a `feed` list source instead of being navigated to, and a
`cached` detail source instead of having its detail pages fetched.
[../ats/](../ats/) is the one user: it reads employer boards straight from the
ATS vendor's public JSON (Greenhouse, Lever, Ashby, SmartRecruiters, Workable,
Recruitee), discovering the boards from the ATS job URLs every other site
already yields. See [../ats/CLAUDE.md](../ats/CLAUDE.md) for the vendor limits,
the age window that is not `MAX_AGE_DAYS`, the retire rule, and why the content
owner hands over its own facts.

## Adding a site

1. Check whether URL-encoded filters work — paste the URL with filters into
   Settings → Job sites and use `genericHandler`. Easiest path.
2. Cookie or localStorage filters? The scraper runs in a real browser profile
   (`CHROME_USER_DATA_DIR`), so manual setup persists. No code change.
3. DOM-driven filters? Write a handler with `applyFilters`. See
   [euremotejobs.ts](./euremotejobs.ts) for the canonical example. Links only
   reachable by clicking or scrolling? Declare `listSource: { kind: 'interactive', extract }`;
   the default `page` source reads `parseListPageLinks` over the served HTML, which
   is the testable one, so prefer it wherever the links are in the markup.
   A posting read without a tab is `detailSource: { kind: 'http' }`; a board that
   publishes its list and postings as JSON is `feed` plus `cached`.
4. Register in [index.ts](./index.ts) and add the bare URL to the job sites; for a
   board a fresh install should walk, to `DEFAULT_JOB_SITES` in core as well. An
   existing `settings.jsonc` keeps its own list, so it gets the board only by hand.
5. Save an HTML fixture under `../../tests/fixtures/`. `pnpm fetch-fixtures`
   saves it scrubbed; a page saved by hand goes through `pnpm scrub-fixtures`
   before its first commit, because a raw page names the signed-in account and
   every employer on it ([scripts/CLAUDE.md](../../../../scripts/CLAUDE.md)).
   Then add a `parseListPageLinks` test against its mock names and job ids.
6. Give it a `name` and, once its pages show which fields never go missing, `requiredFields`; `../../tests/handlers/registry.test.ts` checks them against the saved detail page.
