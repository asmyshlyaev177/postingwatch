# Site handlers

One handler per job board. A handler parses one board (where its links are, how a posting page reads, which work types and metadata it states) and reports facts; it never decides policy, which belongs to the classifiers and gates in core. The registry in [index.ts](./index.ts) matches a URL to its handler and `getHandler()` falls back to `genericHandler`. The hook list and the order the scraper calls them in is [types.ts](./types.ts); this file holds the reasons a hook exists and the per-board quirks that are not visible from the markup.

| Concern | Where |
| --- | --- |
| the hook contract, `ExtractContext`, `LIST_SOURCE` and `DETAIL_SOURCE` | [types.ts](./types.ts) |
| the registry (`match` → handler) and `allHandlers()` | [index.ts](./index.ts) |
| the fallback handler and the shared `<title>` / `og:title` split | [generic.ts](./generic.ts) |
| JSON-LD, description and prose extraction every handler shares | [detail-page.ts](./detail-page.ts), [html-utils.ts](./html-utils.ts) |
| the work-type ladder (`parseWorkTypesJsonLd`, `parseWorkTypesGeneric`, `singleWorkType`, `workTypeFromLocationText`, `workTypesOfYcLocation`) | [work-type.ts](./work-type.ts) |
| `parseLocationGeneric` | [location.ts](./location.ts) |
| the default readiness gate (`waitForStableText`) | [wait-content.ts](./wait-content.ts) |
| jittered pacing for interactive sweeps (`humanPause`, `rand`) | [pace.ts](./pace.ts) |
| `/apply` and other form steps mapped back to their posting | [apply-form.ts](./apply-form.ts) |
| the Google sweep | [google.ts](./google.ts) |
| LinkedIn's three handlers | [linkedin.ts](./linkedin.ts), text rules in [core/linkedin-rules.ts](../../../core/src/linkedin-rules.ts) |
| the ATS feed handler (`feed` list, `cached` detail) | [ats.ts](./ats.ts), readers in [../ats/](../ats/) |
| one file per board | the rest of this folder |
| tests and saved pages | [../../tests/handlers/](../../tests/handlers/), [../../tests/fixtures/](../../tests/fixtures/) |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| add a board | the six steps under this table | `pnpm vitest run packages/fetcher/tests/handlers` |
| change which URLs a handler owns | its `match` entry in the `registry` array in [index.ts](./index.ts) | same |
| add a work-type source or label to the ladder | the board's `parseWorkTypes`; a shared reader goes in [work-type.ts](./work-type.ts), a location word in `workTypeFromLocationText` | same, plus [work-type-jsonld.test.ts](../../tests/handlers/work-type-jsonld.test.ts) |
| add a Google sweep target | a reader's `searchSites` in [../ats/providers.ts](../ats/providers.ts); a vendor with no reader goes in `READERLESS_VENDOR_SITES`, a career-path pattern in `WILDCARD_SITES` ([google.ts](./google.ts)) | `pnpm vitest run packages/fetcher/tests/handlers/google.test.ts` |
| change the sweep's paging or stop rule | `MAX_PAGES`, `MAX_KNOWN_PAGES_IN_A_ROW`, `SOFT_BLOCK_STREAK`, `RESULTS_PER_PAGE` in [google.ts](./google.ts) | same |
| keep a company that floods result pages out of the sweep | `GOOGLE_EXCLUDED_COMPANIES` in `settings.jsonc` (no code change) | a run; `googleQueryTrimmed` in the log means the query hit the 32-word cap |
| change LinkedIn pacing | the `rand(...)` and `humanPause(...)` figures and `TARGET` / `MAX_PASSES` in the guest extract, `listWallRetryDelaysMs` on the public search handler ([linkedin.ts](./linkedin.ts)); `SEARCH_PACE_SCALE` scales every pause without a code change | [linkedin.test.ts](../../tests/handlers/linkedin.test.ts) |
| change a LinkedIn text rule (badge, skip reason, date, description selector) | [core/linkedin-rules.ts](../../../core/src/linkedin-rules.ts), which the extension's pane reader bundles too | `pnpm test` |
| add a metadata source for a board that ships no JSON-LD | its `parseDetailPage`, in the JSON-LD → OG → DOM order below | its test under [../../tests/handlers/](../../tests/handlers/) |
| make a board fetch one page at a time | `maxFetchWorkers: 1` on the handler | a run against the board |
| keep a board off the search browser while another is on it | `serialEntries: true` on the handler | same |
| test a handler against a saved page | add the page under [../../tests/fixtures/](../../tests/fixtures/) (`pnpm fetch-fixtures` saves it scrubbed; a hand-saved page goes through `pnpm scrub-fixtures <file>`), then a test beside the others | `pnpm vitest run packages/fetcher/tests/handlers`, `pnpm scrub-fixtures --check` |
| see which fields a handler misses in a running install | nothing; `pnpm handler-quality [--days N] [--site <name>]` reads the store | |

Adding a board:

1. Check whether URL-encoded filters work: paste the URL with filters into Settings → Job sites and let `genericHandler` read it. No code change.
2. Cookie or localStorage filters? The scraper runs in a real browser profile (`CHROME_USER_DATA_DIR`), so manual setup persists. No code change.
3. DOM-driven filters? Write a handler with `applyFilters`; [euremotejobs.ts](./euremotejobs.ts) is the model. Links only reachable by clicking or scrolling need `listSource: { kind: LIST_SOURCE.interactive, extract }`; the default `page` source reads `parseListPageLinks` over the served HTML, which is the testable one, so prefer it wherever the links are in the markup. A posting readable without a tab is `detailSource: { kind: DETAIL_SOURCE.http }`; a board that publishes its list and postings as JSON is `feed` plus `cached`.
4. Register it in [index.ts](./index.ts) and add the bare URL to the job sites; for a board a fresh install should walk, add it to `DEFAULT_JOB_SITES` in [core/default-job-sites.ts](../../../core/src/default-job-sites.ts) as well. An existing `settings.jsonc` keeps its own list, so it gets the board only by hand.
5. Save an HTML fixture under [../../tests/fixtures/](../../tests/fixtures/). `pnpm fetch-fixtures` saves it scrubbed; a page saved by hand goes through `pnpm scrub-fixtures` before its first commit, because a raw page names the signed-in account and every employer on it ([scripts/CLAUDE.md](../../../../scripts/CLAUDE.md)). Then add a `parseListPageLinks` test against its mock names and job ids.
6. Give it a `name` and, once its pages show which fields never go missing, `requiredFields`; [registry.test.ts](../../tests/handlers/registry.test.ts) checks that each required field has a hook and is found on the saved detail page.

## The two sources

A handler names where its links come from (`listSource`) and how a listed posting is read (`detailSource`). The scraper runs each through one lookup ([../list-source.ts](../list-source.ts), `DETAIL_RUNNERS` in [../scraper.ts](../scraper.ts)) and never infers a source from which hooks exist. Omitting either means the default.

| `listSource.kind` | What runs | Who |
| --- | --- | --- |
| `page` (default) | navigate, `applyFilters`, then `parseListPageLinks` over the served HTML; no parser means no links | every board whose links are in the markup |
| `interactive` | navigate, then `extract(ctx)` drives the live tab; `isStreaming` hands links out per result page through `ctx.emitLinks` | linkedin (both searches), levels.fyi, workday, wttj, google (streaming) |
| `feed` | `fetchLinks()` in Node, no browser; an empty feed ends the site without `linkStats`, so site health is left alone | ats |

| `detailSource.kind` | What runs | Who |
| --- | --- | --- |
| `browser` (default) | a main-browser tab under the handler's readiness profile, then the parse hooks | most boards |
| `http` | plain HTTPS, then the same parse hooks | landing.jobs, nodesk, nofluffjobs, arbeitnow, icims |
| `cached` | `read(url)` returns the posting's facts from what the list call carried; handler health counts every field as answered | ats |
| `none` | one entry per unseen URL titled by `entryTitle`, no fetch, no classification, no `linkStats` | wttj |

## The hooks

- `parseListPageLinks` over an interactive `extract`: the first is unit-testable against a saved fixture, the second needs a live browser. Prefer it wherever the links are in the served HTML.
- `shouldSkipDetail` derives its text through cheerio, scoped to a selector. Matching the whole page false-positives on description prose.
- `workTypeSkipUnknown` is for boards that always display the arrangement (LinkedIn), where a missing badge is suspicious rather than unknown.
- `maxFetchWorkers: 1` is for sites that throttle one session's concurrent requests: levels.fyi silently drops `/v1/job/<id>` when several tabs open together, and arc.dev answered three tabs with HTTP 429 within five postings (2026-09-23).
- `networkIdleTimeoutMs` exists because LinkedIn holds long-poll connections open past render, so the default 8 s fires before the description hydrates.
- `waitForDetailContent` never falls back to `<body>` from a handler's own selectors. An SPA's body holds its inline script text, which clears any length floor while the page still reads "Loading...": arc.dev lost 31 of 42 postings that way (2026-09-23). Only the default gate lists `body`, and last.
- `useSearchBrowser` keeps search-engine sweeps on the throwaway profile, because automated queries can flag the account and not only the IP. Detail pages go back to the main browser, which carries the user's other sessions.
- `perDomainDetailFetch` is for aggregators only. A Google result spans many boards, so each URL needs the profile of the handler matching it rather than the list handler's.
- `isStreaming` on an interactive source overlaps main-browser detail fetching with the search browser's later boards. The scraper dedups across boards, so the overlap is safe.
- `clearSessionBeforeFetch` is scoped to the target's registrable domain so other sites' logins survive. Never set it on a handler that needs a session.
- `requiredFields` lists only fields the board shows on every posting page: a miss logs a warning per page and 8 over 2 runs flag markup drift (rule in [core/health/CLAUDE.md](../../../core/src/health/CLAUDE.md)). The lists were taken from fields present on 97%+ of a handler's loaded pages (10+ pages, 2026-10-03); anything else stays optional, watched on a longer streak.
- `name` keys the handler's drift record, so renaming a handler starts its streaks over. [registry.test.ts](../../tests/handlers/registry.test.ts) fails on a duplicate.
- `isAuthRedirect` reports a landing URL as a login wall (workatastartup's redirect to `/`, LinkedIn's `/authwall`); the list page is tried again after each delay in `listWallRetryDelaysMs`.

## Work types

A confirmed work type outranks the model on the in-person question, so the rungs are ordered by how much they have earned that:

1. A site-specific badge selector. Best, where the board has a stable one.
2. `parseWorkTypesJsonLd`. Reads a structured field and only ever confirms remote: schema.org defines `TELECOMMUTE` and nothing else, so a posting without it is unknown rather than a guess. Not on Ashby or Workable, which mark hybrid postings `TELECOMMUTE` too; Indeed, Recruitee, nofluffjobs and jaabz mark remote ones only (checked 2026-10-03).
3. `parseWorkTypesGeneric`. A text scan, and the weakest: on a board whose chrome reads "Remote Jobs" it calls every posting remote, "Head of Engineering (Berlin, hybrid)" included. Only for boards with no badge at all. It read every Wellfound posting as remote off its "Remote Work Policy" label and every jaabz posting off the nav's "Remote" link, so neither uses it.

An empty list defers to `workTypeSkipUnknown`.

- Boards with no work-type field (Greenhouse, Jobvite) read "Remote" or "Hybrid" where employers type it into the location (`workTypeFromLocationText`); a plain place, or both words, stays unknown. "Anywhere" counts as remote: "Anywhere; Europe" on a remote-filtered Greenhouse search otherwise read as unknown.
- A posting carries every arrangement its board states (`parseWorkTypes` returns a list): Wellfound "Onsite or remote" is on-site and remote, "In office - WFH flexibility" hybrid and on-site, Built In "In-Office or Remote" both, and a YC location lists offices and a "Remote (…)" entry. A board stating one arrangement wraps its reader in `singleWorkType`.
- No text fallback behind a badge: a confirmed work type outranks the model, so a guess is worse than unknown.

## Boards that need a browser

| Board | Reason |
| --- | --- |
| devjobs.at | Vercel bot checkpoint; a plain fetch gets a 429 "Vercel Security Checkpoint" |
| wellfound | DataDome captcha on unauthenticated traffic; the HTML is usually the captcha iframe |
| linkedin (guest) | unauthenticated bulk fetches are throttled into empty or challenge bodies |
| ziprecruiter.ie | Cloudflare answers a plain fetch with its 403 "Just a moment..." challenge, which the browser passes by itself |

Everything else with a server-rendered JSON-LD body declares the `http` detail source and skips CDP entirely: landing.jobs, nodesk, nofluffjobs, arbeitnow, icims.

## Per-board quirks

The generic handler still takes the JSON-LD description first, for the simhash only: the gates read a generic page's text, because careers-site JSON-LD is often one paragraph ([core's "Pages no board handler knows"](../../../core/src/CLAUDE.md#pages-no-board-handler-knows)).

Each is a reason a handler cannot be simplified to the generic one.

- **4dayweek**: the header chip reads "\<arrangement\> · \<place\>" ("Remote · USA"), giving both facts; the sidebar "Location" block is only a fallback. Its own board is off the default job sites, and its postings arrive through remotefrontendjobs' feed.
- **arc.dev**: the detail dialog has two columns. `#tab-job-details` is the employer's posting; `.details` is Arc's own summary, whose "Not open to candidates in \<your country\>" line is derived from the ticked regions and appears on globally-hired roles too, and the classifiers read it as a statement about the applicant. The dashboard renders that column 1.3-1.6 s after navigation behind a "Loading..." shell, so the readiness gate waits on it; a 429 from its API leaves the shell for good, and one tab at a time drew none in 12 postings.
- **ashby**: the work type is read only off the rendered left pane's "Location Type" row (`.ashby-job-posting-left-pane`; the section classes are hashed). The JSON-LD leaves on-site unmarked and marks hybrid `TELECOMMUTE`, so it gets no rung; before the row was read, 4 of 10 Ashby postings from the Google sweep were on-site or hybrid outside the allowed places (2026-10-03).
- **builtin**: the sticky bar's Apply button is matched on `aria-label="Not Eligible"`, not visible text, so a description mentioning "not eligible" stays out of it. No parent scope: the server ships the button inside an Alpine `<template x-if>`, which cheerio's `.find()` cannot reach. Location sits beside a `fa-location-dot` icon and the grandparent block keeps "Hiring Remotely in Prague, CZE" whole; HQ rows use `fa-map-location-dot`. A multi-location posting shows only "4 Locations" and keeps the names in that label's Bootstrap tooltip (`data-bs-title`, or `data-bs-original-title` once the page's script ran), read into a `;`-separated list; 106 stored jobs carried the bare count on 2026-10-24.
- **devjobs.at**: "Arbeitsmodell" lists every model offered, and remote wins if present. No text fallback.
- **dice**: prints a glued "Full TimeOn-site" badge in the header even on fully remote listings, which the remote classifier over-trusts into dropping the role, so no work type is read. The badge exists only in the header, never in the JSON-LD, so the generic JSON-LD parser is used whole, address included.
- **greenhouse**: `my.greenhouse.io/jobs/<company>/<id>` is an SPA route with no description markup, behind the account session, so it is rewritten to `job-boards.greenhouse.io`, which serves the same posting publicly. Those pages ship no JSON-LD, so company comes off `<title>` ("Job Application for \<Title\> at \<Company\>"); `companyFromTitle` only splits on `" | "`, so without parsing it here the (company, title) cross-listing dedup would silently never fire.
- **icims**: reached through the Google sweep (`READERLESS_VENDOR_SITES`). `<tenant>.icims.com/jobs/<id>/<slug>/job` is a branded shell whose body is an iframe, so the generic reader stored only "Skip Branding ©2026" for 188 postings from 77 tenants in 14 days and every one dropped unread (2026-10-24); `icimsPostingPage` rewrites the link to `/jobs/<id>/job?in_iframe=1` in [../posting-link.ts](../posting-link.ts) before the claim, which is the posting itself with its JSON-LD, and the key drops the slug and the `?mobile=false&width=…` embed parameters the sweep surfaces. No tenant sets `jobLocationType` (0 of 7 remote postings): remote sits in the JSON-LD address (`streetAddress` "Remote - US Or Canada", `addressLocality` "Remote") or in a header field the tenant named itself ("Job Locations: US-Remote", "Position Type: Remote", "Job Location: US-Telework-Telework"), so the handler reads them all as location text. The address prints `UNAVAILABLE` for blank fields; with no city left the location is the header's own form ("US-Telework-Telework"). A closed posting answers 410 with the tenant's listing page, which carries no JobPosting, so it is skipped as `closed`.
- **indeed**: React Native Web markup, every class hashed, no `#jobDescriptionText`, no location `data-testid`. JSON-LD carries the description word for word, so it is read first and the rendered block only for a page without it. All four searches share `/jobs`; why that matters is in [../CLAUDE.md](../CLAUDE.md). The work type is the "Hybrid work" badge matched on its whole text, else JSON-LD `TELECOMMUTE`, which Indeed sets on fully remote postings only (3 hybrids checked, 2026-10-03).
- **jaabz**: the work type is the posting's own `.remote-inline` badge in the hero; the nav links "Remote" on every page.
- **landing.jobs**: no `parseLocation`: a global-remote posting lists ~250 countries under `applicantLocationRequirements`, and the generic extractor would report whichever sorts first ("Aruba").
- **levels.fyi**: job ids are base36 (`?jobId=0onkt9m5fluck`), so a digits-only rule drops every link the board serves; the id is opaque, and only a length floor rejects nav junk. `jobIdKey` in `core/src/url.ts` must agree.
- **lever**: `.posting-headline .posting-categories` holds the place (`.location`) and the arrangement (`.workplaceTypes`). Some postings show the board's "All" filter label as the place (the saved fixture does), which reads as unknown; 136 of 136 rows in one store named a real place (2026-10-03). The JSON-LD can fall past the extraction size cap on long pages, so title and description fall back to Lever's stable DOM classes and company to the URL's first path segment.
- **nodesk**: job and category pages share the `/remote-jobs/` namespace, so links come off the job cards (an `<li>` holding both the title link and a `/remote-companies/` profile link) rather than a path match. Expired postings stay listed with a "no longer available" body, so `shouldSkipDetail` drops them.
- **nofluffjobs**: the posting splits across `#posting-description`, `-requirements`, `-tasks` and `-specs`, and the JSON-LD description carries only the first. Localized variants (`/pl/job/…`) are one posting in another UI language and normalize to `/job/<slug>`.
- **onlyfrontendjobs**: reached through the Google sweep. New postings carry a JSON-LD `JobPosting`; older ones do not, and their header label reads a capped "14 days ago", which is the date the handler takes. The exact date is a `postedAt` in the Next.js flight data, but both detail readers strip every non-JSON-LD script, so the handler does not read it. The company is the `/companies/` link right after the `h1`; the cards link other companies. Apply reads `disabled` on a logged-out fetch, so it is no closed signal.
- **remotefrontendjobs**: its own `/<cuid>-<slug>` pages are stubs under 900 characters with no description. The feed at `/api/jobs` carries the source URL per job in a `link` field; the rendered markup does not, because those URLs live only in the App Router flight payload and `pageExtractor` strips every `<script>` before a handler sees the HTML.
- **techtree**: the generic JSON-LD parser sees nothing once scripts are stripped, so location comes off the first chip carrying the rendered label class.
- **wellfound**: the work type is the "Remote Work Policy" field's value, mapped by `REMOTE_WORK_POLICY` ("Remote only" remote, "Onsite or remote" on-site and remote, "In office - WFH flexibility" hybrid and on-site, "In office" on-site); any other value, and a posting showing "Hires remotely in" with no policy field, stays unknown.
- **weworkremotely**: `/remote-jobs/` is also the nav's namespace (`find-your-plan`, `post-a-remote-job`), so the readiness selector excludes both; matching them reported a ready listing on a category holding no jobs. The front-end category is one such (0 jobs in the HTML and its RSS against 43 in full-stack, 2026-08-24), which is why the default job sites watch full-stack instead.
- **workable**: one posting is served on two hosts with unrelated markup (`apply.workable.com` careers page, `jobs.workable.com` board) and a Google sweep surfaces both. Every field reads JSON-LD first because it is the only source the two render identically, so the simhash deduper sees one job. Both hosts split the body across sibling sections; taking only the first yielded 41% of the body on the board and nothing on the careers page, which let duplicates through. `company-description-parsed-html` is excluded because that blurb repeats verbatim across every posting. The work type has no JSON-LD fallback: hybrid postings carry `TELECOMMUTE` too. `jobs.workable.com/jobs/<uuid>` is Workable's Markdown feed for agents (text/markdown with or without `.md`), and `workablePostingPage` rewrites it to `/view/<uuid>` in [../posting-link.ts](../posting-link.ts) before the claim, so it is never stored as unparsed text.
- **workatastartup**: every field but the title comes from the Inertia page object in the root's `data-page` attribute, not the markup; a redesign kept those props and replaced every element the old selectors read ("Google Cloud" became the location). `companyFromTitle` cannot get the company (the title joins with `" at "`) and the cross-listing dedup needs it. The description is the company blurb, the role and the stack, with location, commitment, visa and experience in front: the blurb alone let three non-engineering roles pass, and "US citizen/visa only" is stated nowhere in the prose. The `/companies` directory needs the browser's workatastartup login; a lapsed one redirects to `/`, whose featured jobs read as a healthy list, so `isAuthRedirect` reports that redirect as a login wall. The public `/jobs` page is no substitute: it ignores the directory's remote, role-type and visa filters.
- **whoishiring**: a map app (MapLibre) that renders nothing without WebGL (Stealth notes in [../CLAUDE.md](../CLAUDE.md)). Its whole page is drawn by a bundle Cloudflare's Rocket Loader starts after the load event, so a stalled bundle passes the 5 s network wait and the list reads 0 chars (1 run of 23 by 2026-10-15); an empty list page is loaded once more (`pageBatches` in [../list-source.ts](../list-source.ts)), and a stalled wait names its pending requests. A tab without focus emulation draws no results at all, so a probe must use the fetcher's own tab setup (`installStealth`). A posting's page lists jobs with the linked one first; only that header and `.ItemDescription` belong to the posting, and "Remote" is a badge in the header's `.attrs`.
- **ycombinator**: postings live at `/companies/<slug>/jobs/<id>`, outside the `/jobs` listings, so the registry matches both. The chip row after `h1.ycdc-section-title` is spans separated by `mx-2` spans; the last non-separator span is the location, and the work type follows workatastartup's rule on that same YC location (`workTypesOfYcLocation`).
- **ziprecruiter.ie**: server-rendered `/jobs/<id>-<slug>` cards, and on every posting page a JSON-LD `JobPosting` whose text the rendered `.job-body` repeats word for word (24 of 24 pages, 2026-10-16). ziprecruiter.com is another app, so the registry matches the Irish host only. One feed can file a job title before the employer ("\<title\> @ \<Company\>", 29 of 96 postings on five list pages), so the company is the part after the last " @ ", and nothing after it reads as no company. No work type: the Workplace facet files every posting under On Site (2,469 of 2,469 for "remote"), `remote=remote` and `remote=hybrid` list nothing, and the JSON-LD has no `jobLocationType`. A search lists by Best Match unless the URL says `sort=published_at`, and a run reads its first page (20 cards) only, so the job-site line carries the sort.

## The Google sweep

Google queries per ATS domain and per self-hosted career path, scraping the organic result links: direct ATS detail-page URLs their own handlers parse. Board discovery is the other half of its job ([../ats/CLAUDE.md](../ats/CLAUDE.md)). Measurements are from 2026-10-23 unless dated otherwise.

- Two passes, title then body. The title pass runs on every target (`SWEEP_QUERIES`), the body pass on vendor targets only.
- `intitle:` makes every result on-keyword and keeps the path-wildcard targets (`*/jobs/*`) from returning listing pages ("Browse jobs"), so wildcards get no body pass.
- The body pass still finds postings with a generic title ("Software Engineer II") and pays off only on ATS hosts. It runs second, so the title pass's finds read as repeats and stop its paging early.
- Both passes add the spaced spelling of Frontend, Backend and Fullstack ("Front End") from `compoundSpellings` in core's `search-match.ts`, the same table the ATS title gate and the ghost check's title key read. Google reads a hyphen inside a quoted phrase as a space, so it also finds "Front-End". With `GOOGLE_SEARCH_MATCH=all` a title's spellings stay OR'd and the titles are ANDed.
- Vendor targets come from the readers' `searchSites` in [../ats/providers.ts](../ats/providers.ts), plus `READERLESS_VENDOR_SITES` (iCIMS and Workday, which have no reader), so a new reader is searched without touching this handler. A site under another target's site (jobs.eu.lever.co under lever.co) is left to that broader query (`broadestSites`).
- Dropped on measurement (25 runs, 2026-10-21 to 23): jobvite.com, workforcenow.adp.com, myjobs.adp.com, rippling.com, rippling-ats.com and `*/openings/*` returned under 6 links a query and 0-8 new URLs in all, mostly reddit and pypi padding; `*/join-us/*` returned spam hosts; workable.com's 424 rows passed 4 and the global Workable search already reads it whole.
- A vendor with a feed reader but no `searchSites` is never discovered: a `site:` query is the only discovery route a vendor has.
- Ten results a page (`RESULTS_PER_PAGE`), and `num=100` does not work. Lever alone had 55 distinct results in a 3-day window across 11+ pages, and pages repeat results, so a page count is the wrong stop.
- Stop rule: a query ends after `MAX_KNOWN_PAGES_IN_A_ROW` (2) pages in a row bring no new link, not one, because a known-only page 1 said nothing of page 2 in a live sweep (page 1 of every established target 100% known, Workday and `*/jobs/*` still 80-100% new at page 9). `MAX_PAGES` is 15.
- A link is new by the key the store records its posting under (`readPostingLink` in [../posting-link.ts](../posting-link.ts), checked against `knownUrls()`, read once per sweep), so the sweep and the scraper agree: an `/apply` link whose posting is stored is known, and a blacklisted or file link is neither new nor handed on.
- Paging is the `#pnnext` click only, after a skim to the bottom. A direct `start=` load is the load-then-jump Google flags, so a missing or unclickable Next ends the query. The next page is read only once `location.href` has changed, because the click returns before the navigation commits.
- `GOOGLE_EXCLUDED_COMPANIES` (default Jobgether, a junk board `BLACKLISTED_COMPANIES` also lists by default) adds `-"<name>"` to every query. Jobgether held ~93 of lever's 120 results; Clera and EPAM do the same on Ashby and careers pages.
- Google reads at most 32 words per query (`MAX_QUERY_WORDS`), so `BLACKLISTED_COMPANIES` cannot go into the query whole; only the names that flood result pages belong in the exclusion list. A query past the limit loses its exclusions, then its spaced spellings, never `site:`, `after:` or a keyword, and the sweep logs `googleQueryTrimmed` once.
- Neither Google list takes a double quote. Google has no escape inside a quoted phrase, and a stray quote drops the `after:` bound, so the settings schema refuses one.
- `googleSweepDone` is logged only when every query ran. A wall no profile got past, or a failed rotation, ends the sweep without it, and the e2e suite reads it as proof the sweep was not cut short.
- One Google line runs the whole sweep. The scraper drops any further Google line before scheduling and names it in a warning; `serialEntries` keeps a Google line off the search browser while another is on it.
- The first query is not loaded twice. The scraper lands on `resolveUrl()`, the first target's title-pass page 1; the sweep reads that page when its `q` matches, since Google rewrites the other parameters.
- Profile rotation counts SERP page loads, checked between queries and never after the last one.
- A profile can be soft-blocked: Google answers every query "did not match any documents" with no captcha, so `BLOCKED_JS` sees nothing. One profile read 0 links on all 8 of its queries while another had filled 9 pages on the same query an hour before. So a page reads as `results`, `empty` (`NO_MATCH_JS`, or a results box with no result link) or `blocked` (the wall), and the page line (`googlePage`, `googleLink`) names the profile.
- `SOFT_BLOCK_STREAK` (2) empty page 1s in a row on one profile rotate to the next, which reads both queries again; a query empty on two profiles in a row is Google's answer and is not read a third time. A later page that comes back empty ends its query and does not count. Without a pool (`SEARCH_PROFILE_COUNT=1`) the sweep logs `googleSoftBlock` and reads on.
- A wall that outlasts the solver and the manual timeout rotates too. The next profile reads the query again from page 1, and the pages read before the wall do not count toward the two-known-pages stop. Without a pool the sweep stops.
- Those rotations share a budget of one per pool profile per sweep (`searchProfileDirs.length`), so a Google-wide outage cannot rotate forever. Once it is spent a soft block is logged and read past, and a held wall stops the sweep. The periodic rotation above is not counted.
- Results are wrapped in `/goto?url=<blob>` and the blob is encrypted server-side, so the target is readable only from the 302's `Location`. The page cannot read it (a cross-origin fetch gives an opaque redirect), so the resolve happens in Node, cookieless, `GOTO_CONCURRENCY` requests at a time, one per unique wrapper. Successes are cached for the run; a failure is not, so the next sweep retries it.
- No `humanInput` by default. Real wheel and click input trips `/sorry` less often, but it only reaches a selected tab, and selecting one throws the browser window in front of whatever the user is doing, every run. `HUMAN_INPUT=1` trades the interruption back for the lower wall rate.
- A `/sorry` wall is not fatal. The search browser is headful, so the sweep waits out the manual timeout for a human to clear it, then rotates if it is still up. Later queries re-hit `/sorry`, which is why handlers notify through `ctx.alertChallenge` rather than the initial-navigation path.
- `ctx.solveChallenge()` gets first refusal, and `BLOCKED_JS` still decides. The sweep reads its page through `ctx.evaluate`, with no tab client to hand the shared `readPageSignals`, so the handler checks the wall itself (`waitForWallCleared`). That check is what confirms a solved wall; the solver's return value only says a widget was clicked. After a click it polls for the 15 s the first-load path allows before waking anyone: a single look at 2 s woke the user 7 times for walls that lifted 6-11 s later (2026-09-21/22).
- `GOOGLE_SEARCH_URL` (environment only) points the sweep at the e2e suite's search page and `/sorry` wall. Nothing else sets it.

## Apply-form links are read as their posting

`uniquePostingUrls` in [../scraper.ts](../scraper.ts) passes every listed link through `unwrapApplyForm` ([apply-form.ts](./apply-form.ts)) before the API claims it, so `…/position-123/apply` is claimed, fetched and submitted as `…/position-123`.

- Why before the claim: a form page shows the form, and the keyword gate reads the page text. In one store 74 postings had been judged on their form alone (41 dropped for no keywords, 6 as not a job), and 19 postings listed beside their form had a second row (2026-09-29).
- Where they come from: 95 of 96 form links came from the Google sweep, one from remotefrontendjobs' feed. None landed on a form by redirect.
- The routes: `/apply` and `/application` (Workable, Lever, Ashby, Workday, Breezy), Workday's `/apply/applyManually`, `/apply/useMyLastApplication` and `/apply/autofillWithResume`, Recruitee's `/c/new`, and iCIMS's `/job/login`.
- Only a trailing step is cut, and two path segments must remain. JazzHR serves its postings under `/apply/<id>/<slug>`, and `<co>.applytojob.com/apply/` is a board root. No posting among 18k URLs ended in one of these steps.
- The trailing slash stays as listed. Ashby, Lever, Workday, Breezy, Recruitee and iCIMS postings never carry one and Workable's do, so a rule that adds one keeps a form from matching its own posting.
- A fetch-the-posting retry when the form came back empty is not a substitute: Workday, Lever and Breezy render their forms, which were then classified as postings. Each unwrap logs `scraperReadAsPosting` at debug.

## LinkedIn

The rules read off a posting's text are `@postingwatch/core/linkedin-rules`, shared with the extension's pane reader: the work-type badge, the skip reason (closed, applicant counts, a repost's count ignored), the relative and `Posted` dates, and the description selectors. One copy, because LinkedIn renames attributes (`data-sdui-component` → `componentkey`) and a second copy misses the rename.

The largest handler, and the only one with three entry points: `linkedin-search` (authenticated), `linkedin-public-search` (guest) and `linkedin-detail`, used when another board's result resolves to a LinkedIn URL.

- Only the canonical URL, country subdomain and slug as the cards link it, serves a JobPosting JSON-LD. Checked 2026-09-04 across three jobs: `uk.linkedin.com/jobs/view/frontend-developer-at-noir-4463377776` carries one, while `www.linkedin.com/jobs/view/<id>`, `www` + slug, and `uk`/`ie`/`ca`/`in` + bare id all return zero. Rebuilding a bare-id URL throws away the exact `datePosted`, `validThrough` and clean company name.
- `<title>` has three shapes, all ending in a LinkedIn trailer: `"Title | Company | LinkedIn"` (browser), `"Company hiring Title in Location | LinkedIn"` (static HTTP), `"Title at Company — Location | LinkedIn Jobs"` (guest HTTP). Pinned by [linkedin.test.ts](../../tests/handlers/linkedin.test.ts).
- A guest posting's company is the header's first `.topcard__flavor`, plain text when the company has no LinkedIn page and in any language. `<title>` misses both of those (`"Title en Company — Chile | Empleos de LinkedIn"`); 10 of 12 company-less rows read a company there (2026-10-11). The fetcher opens the slug URL the card links (`/jobs/view/<slug>-<id>`), so a test passing a bare-id URL misses what a fetch sees.
- A hiring platform's posting names its poster only in the hiring line. Jobgether, Wiraa, TalentHop and Torentify posts have no `/company/` link and no company in `<title>`, so `parseDetailPage` falls back to "See who X has hired for this role"; the blacklist gate reads nothing from a missing name (573 rows with no company in one store, 422 with that line, 2026-10-09).
- Work type is read off badges, never `parseWorkTypesGeneric`. SDUI pages have hashed classes and no `<h1>`, so no stable selector reaches the badge; it is found by scanning leaf spans whose whole text is the work type. The generic text scan matches "remote" out of titles and descriptions. JSON-LD is different, because it reads a structured field and only ever confirms remote.
- A guest wall is LinkedIn's rate limit, one request at a time. It answers 429 (999 under parallel tabs) and moves the page to `/authwall` or the homepage, and the next request reads normally. A kept guest session is walled after ~10 pages; a wiped one read 60 of 60 at 2-3 s apart (2026-10-14). Hence `clearSessionBeforeFetch` and `maxFetchWorkers: 1` on every LinkedIn handler, the public search's retries 5, 10 and 30 s later (`listWallRetryDelaysMs`), and the recheck reading on past a single wall.
- The guest search loads in batches on a real scroll event. Jumping to `document.body.scrollHeight` does not fire the XHR (parked at the bottom nothing scrolls again and the list stalls at ~60), so the sweep steps down in random chunks, clicks "See more jobs" each pass, and waits for the batch it asked for rather than a fixed time, up to `TARGET` (160) ids or `MAX_PASSES` (30). No cards after a pass means the guest was bounced to the homepage; five flat passes in a row mean the sign-in wall stopped further loading.
- No `parseListPageLinks` on the public search handler, deliberately. An `interactive` source's links are what `extract` returned; `parseListPageLinks` is read only by the `page` source, so adding one here would be dead code that reads as if it fed the sweep.
- Sidebar cards share the selected job's markup, so anything read from a detail page must be scoped to the card whose href carries the current job id.

## Detail metadata: JSON-LD → OG tags → DOM

`parseDetailPage` sources title, company and date in this order:

1. JSON-LD. `parseDetailPageGeneric(html)` ([detail-page.ts](./detail-page.ts)) reads the `JobPosting` structured data most boards embed. Cleanest when present.
2. OpenGraph and `<title>`. When a site ships no JSON-LD (workatastartup), recover the title from `<meta property="og:title">`, falling back to `<title>`. The browser's `htmlExtractor` prepends `<title>`, `og:title` and head JSON-LD to the body HTML ([detail-pool.ts](../detail-pool.ts)) so these are available even though only body HTML is otherwise passed. og:title is almost always `"<Title> | <Site Name>"`, so split on `" | "` and take the relevant part, the shared mechanism in [generic.ts](./generic.ts), [linkedin.ts](./linkedin.ts) and [workatastartup.ts](./workatastartup.ts). cheerio decodes entities and ignores attribute order.
3. Scoped DOM selectors: site-specific anchors or spans for anything OG does not carry. A board's own page data ranks above them where it exists: workatastartup's Inertia `data-page` props outlived a redesign that broke every selector its handler had.

- A description is markdown. Take it through `extractDescription`, `extractDescriptionSections`, `extractProseBlock`, `descriptionMarkdown` or `markdownOf`; `.text()` flattens its paragraphs and lists into one line.
- `og:description` is usually truncated (~160 chars): prefer a full in-page selector (`.prose`, `main`) via `extractDescription`, and use og:description only as a last resort.
- If `parseDetailPage` returns no `company`, the scraper falls back to `companyFromTitle` (`@postingwatch/core/utils`), which splits on `" | "` and not on `" at "`, so a `"Role at Company"` title yields no company and silently skips the `(company, title)` cross-listing dedup unless the handler parses company itself.

## `ExtractContext`

Passed to `applyFilters` and an interactive source's `extract`: `evaluate(expr)`, `sleep(ms)`, `waitMs`, plus helpers built on `evaluate` (`type(selector, text)`, `click(selector)`, `waitFor(selector, timeoutMs=10000)`) and the human-shaped `humanScroll` and `humanClick`. Prefer the helpers over hand-rolled `evaluate` strings; handlers stay readable.

For a challenge hit mid-sweep there are two more: `alertChallenge(message)` fronts the tab and notifies, and `solveChallenge()` clicks the widget through SeleniumBase under `BOT_BYPASS_MODE=auto`, false in every other mode. A `true` return means it clicked, not that the wall lifted, so the handler's own check decides; see `waitForWallCleared` in [google.ts](./google.ts) and the solver notes in [../CLAUDE.md](../CLAUDE.md). `rotateSearchProfile()` swaps the search browser onto another pool profile and is a no-op without a pool.

## Sources that need no page at all

A handler may declare a `feed` list source instead of being navigated to, and a `cached` detail source instead of having its detail pages fetched. [ats.ts](./ats.ts) is the one user: it reads employer boards straight from the ATS vendor's public JSON (Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee), discovering the boards from the ATS job URLs every other site already yields. [../ats/CLAUDE.md](../ats/CLAUDE.md) has the vendor limits, the age window that is not `MAX_AGE_DAYS`, the retire rule, and why the content owner hands over its own facts.
