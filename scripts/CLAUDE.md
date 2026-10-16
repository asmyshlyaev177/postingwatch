# scripts

Dev tooling. Each script states its purpose in its header comment; this file holds what spans files and the measurements behind a script's choices.

## Scrubbing fixtures

A saved page is a slice of a real session: the signed-in account (name, email, handles, avatar, account ids), recruiters and hiring teams, founders, pictured employees, and every employer on the page with its logo. An llm-bench case carries the same in posting text. None of it is committed, and scrubbing after a commit is too late, because history keeps the original.

Fixtures committed before 2026-09-26 are unscrubbed in history. A public copy of this repo needs a fresh history, not only the current tree.

- `pnpm fetch-fixtures` and `fetch-location-samples.ts` scrub what they save. Anything saved another way goes through `pnpm scrub-fixtures <file>` before its first commit.
- `tests/scrub-fixtures.test.ts` fails on any committed fixture the scrubber would still change; `pnpm scrub-fixtures --check` asks the same from the shell.
- The guard proves only what the scrubber can see. Names that appear as plain text are yours to find.

### What the scrubber cannot see

It replaces names a page states as data (JSON-LD employer, name and handle fields, LinkedIn member links) and shapes (emails, images, tokens), everywhere they recur. It has no way to tell a name in prose from any other capitalised word, so read the visible text and the alt texts for:

- employers on list cards and sidebars, and in job titles ("Senior Engineer, <brand>");
- "Meet the hiring team", "Contact the job poster", "… and others in your network", pictured employees, testimonials;
- the signed-in account greeted by first name ("Hi, <first name>!"), which no field repeats;
- nicknames built from a company name ("Acmers") and slugs inside ids, classes and share links;
- postal codes that name one address, such as an Irish Eircode on a sidebar card;
- ids inside encoded tokens: ZipRecruiter's `data-track` attributes are JWTs whose payload holds the real job id.

List what you find in a names file outside the repo, one per line: `company|person|handle <real> [=> <mock>]`, `#` for comments. Then run `pnpm scrub-fixtures --names <file> <fixture>`. Never commit that file: it maps real names to the pages that held them.

Text glued across elements ("AcmeSenior Developer", "AcmeRemote") has no word boundary, so replace those by hand after the scrub. A single first name is replaced page-wide only when listed; from a field alone it is too common a word ("Will you join?").

### Mock data

- Mocks come from fixed pools in the script (Alice Doe, Cobalt Heron, `alice-doe`, `https://example.com/image.png`), picked by a hash of the real name. The same name gets the same mock in every file, and no real-to-mock table exists to leak.
- A pool name reads as already scrubbed, which is what makes a second run a no-op. A mock from outside the pools reads as real and is replaced again.
- Legal forms and Workday's numeric entity code stay (`Cobalt Heron, LLC`, `2100 Cobalt Heron`), so the parsers that strip them are still tested.
- A company named like a work-type badge or a board the handlers route on (Remote, LinkedIn, Indeed) is never replaced, because the handlers read those words.
- Write the test against the scrubbed page, its mock names and its random job ids.

### Job ids

A job id leads back to the real posting, company and all, so every id in a posting link is swapped for a random one of the same shape: digits stay digits, hex stays hex, letters keep their case, a UUID keeps its dashes and version.

- The random id is a hash of the real one, so a posting keeps one id across every fixture and test.
- Its last three characters are a check over the rest. That is how a second run, and the guard, tell a random id from a real one; a real id passes by chance about once in a thousand.
- Digit and hex ids shorter than eight characters grow to eight. Three check digits would leave a four-digit id one random digit, so postings would share ids; grown, a real short id can never pass for a random one.
- A four-digit id changes only inside links, because the same digits in the prose may be a year or a count.
- The scrubber finds ids in posting links (a `/jobs/`-style segment, a `<title>-at-<company>` slug, a jobs or careers host, a `jk`/`jobId`/`currentJobId`/`gh_jid` parameter, the page's own source or canonical URL) and in `data-job-id`, `data-jk`, `urn:li:jobPosting` and `jobId` fields. An id written only in prose is not found.

### llm-bench cases

`llm-bench/mine-log-cases.ts` surfaces real postings, and a case copied from it still needs the scrub. Bench bodies glue page text together ("Skip to main contentAcmeBackend Engineer"), so replace each case's employer and people by hand as well.

## Workday discovery and filtering

- Every tenant is `<tenant>.wd<N>.myworkdayjobs.com/<locale?>/<site>`, and the CXS API needs both halves. Certificate transparency lists 93 wildcards (`*.wd5.myworkdayjobs.com`) and no tenant, so `discover-workday.ts` reads Common Crawl's index, whose crawled pages pair the host with the site slug.
- Workday full-texts the description and ANDs a multi-word `searchText`. On NVIDIA "visa" hits 72 and "sponsorship" 1, yet "visa sponsorship" hits 0, so `filter-workday.ts` searches conjunctions.
- Single terms match store roles: "react" alone returns 9,217 of CVS's 19,546 openings, led by Pharmacy Technician, and "front-end" returns 1,086 Dollar Tree store roles. "react typescript" returns 4, 1 and 0.
- The list response collapses locations to "6 Locations" and carries no description, and a document-level AND of "react remote" proves only that both words appear somewhere, so each match's own posting is fetched (description, `location`, `additionalLocations`, `country`).
- Facets are set per tenant: NVIDIA exposes locationHierarchy2 "Location Type" [Office/Remote], Watts Water calls it `remoteType`, Motorola `locationCountry`, and Baker Tilly publishes neither.

## research/

One-off experiments that no package or script imports: `origin_test.ts` (where a comment's author writes from, by model) and `find-dependents.ts` (the companies shipping Alex's libraries, `pnpm find-dependents`). Each says so in its header; nothing here runs in the bot.

### origin_test.ts

- Best result: z-ai/glm-5.3-flash at temperature 0.4, 41/60 over three runs.
- Without the fluent-bilingual transfer tier (7.a2), Israeli English scores 0/5. Without the anti-default rule, every fluent text is answered "United States".
- Kaplan's 1966 shapes were tried in full and trimmed, and both scored worse: a 90-word comment has no paragraph movement to read, and the "Oriental gyre" framing alone cost China 9/15 -> 6/15.
