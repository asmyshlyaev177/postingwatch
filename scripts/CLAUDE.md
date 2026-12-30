# scripts

Dev tooling. Each script states its purpose and its command in its header comment; this file holds what spans files and the measurements behind a script's choices.

| Concern | Where |
| --- | --- |
| scrubbing saved pages and bench cases of real people and companies | [scrub-fixtures.ts](scrub-fixtures.ts), guarded by [../tests/scrub-fixtures.test.ts](../tests/scrub-fixtures.test.ts) |
| saving fixtures from live boards, scrubbed | [fetch-fixtures.ts](fetch-fixtures.ts), [fetch-location-samples.ts](fetch-location-samples.ts) |
| model benches over the merged prompt and the location fallback | [llm-bench/](llm-bench/) |
| finding and narrowing Workday career sites | [discover-workday.ts](discover-workday.ts), [filter-workday.ts](filter-workday.ts) |
| the GeoNames city list | [build-cities.ts](build-cities.ts) |
| replaying the store through the markup-drift rule | [drift-backtest.ts](drift-backtest.ts); results in [../packages/core/src/health/CLAUDE.md](../packages/core/src/health/CLAUDE.md) |
| one-off experiments nothing imports | [research/](research/) |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| scrub a fixture saved by hand, before its first commit | nothing | `pnpm scrub-fixtures <file>`, then read the visible text (below) |
| scrub names the scrubber cannot see | a names file outside the repo | `pnpm scrub-fixtures --names <file> <fixture>` |
| check every committed fixture | nothing | `pnpm scrub-fixtures --check`, or `pnpm test` |
| teach the scrubber a new credential or account record | `SECRET_FIELD`, `JWT`, `ACCOUNT_RECORD` or `PERSONAL_KEY` in [scrub-fixtures.ts](scrub-fixtures.ts) | `pnpm test`, then `pnpm scrub-fixtures` |
| block a private word (a phone number, an address, an employer) in every file | `data/private-terms.txt`, a term per line, git-ignored | `pnpm lint:secrets` |
| add a mock name | `FIRST_NAMES`, `LAST_NAMES`, `COMPANY_WORDS` or `COMPANY_NOUNS` in [scrub-fixtures.ts](scrub-fixtures.ts) | `pnpm test` |
| keep a company name the handlers read | `PROTECTED_NAMES` in [scrub-fixtures.ts](scrub-fixtures.ts) | `pnpm test` |
| teach the scrubber a new job-id link shape | `JOB_ID_PARAM`, `JOB_SEGMENT`, `POSTING_PATH_IDS` (an id inside the path), `SCOPED_LINK_IDS` (an id parameter on one host's links) or the slug rules in [scrub-fixtures.ts](scrub-fixtures.ts) | `pnpm test` |
| bench the merged prompt or the location fallback | a case in [llm-bench/fixtures/](llm-bench/fixtures/) | `pnpm --filter @postingwatch/llm-bench eval:merged` or `eval:location` (`eval` watches) |
| see what each model makes of one listing | nothing | `pnpm --filter @postingwatch/llm-bench probe-listing` |
| measure the pre-screen | nothing, or a `--questions <file.json>` | `pnpm --filter @postingwatch/llm-bench probe-prescreen` |
| rebuild the Workday tenant list | nothing | `pnpm discover:workday`, then `pnpm filter:workday` ([../tests/filter-workday.test.ts](../tests/filter-workday.test.ts)) |

## Scrubbing fixtures

A saved page is a slice of a real session: the signed-in account (name, email, handles, avatar, account ids), recruiters and hiring teams, founders, pictured employees, and every employer on the page with its logo. An llm-bench case carries the same in posting text. None of it is committed, and scrubbing after a commit is too late, because history keeps the original.

- `pnpm fetch-fixtures` and `fetch-location-samples.ts` scrub what they save. Anything saved another way goes through `pnpm scrub-fixtures <file>` before its first commit.
- [../tests/scrub-fixtures.test.ts](../tests/scrub-fixtures.test.ts) fails on any committed fixture the scrubber would still change; `pnpm scrub-fixtures --check` asks the same from the shell.
- The guard proves only what the scrubber can see. Names that appear as plain text are yours to find.
- The pre-commit hook runs the same check on staged fixtures and secretlint (`.secretlintrc.js`: known key shapes, JWTs, your private terms) on every staged file; `pnpm lint` runs secretlint on the whole tree.
- Until 2026-12-30 three Dice pages held a live session token and a Work at a Startup page its reader's phone, salary and work history, and taking them out meant rewriting history. The names were scrubbed, but nothing looked for a JWT or for a record with no shape of its own. Capture pages signed out where the board allows it.

### What the scrubber cannot see

It replaces names a page states as data (JSON-LD employer, name and handle fields, LinkedIn member links) and shapes (emails, images, tokens), everywhere they recur. It has no way to tell a name in prose from any other capitalised word, so read the visible text and the alt texts for:

- employers on list cards and sidebars, and in job titles ("Senior Engineer, <brand>");
- "Meet the hiring team", "Contact the job poster", "… and others in your network", pictured employees, testimonials (in a page's plain text, `stripHiringTeam` in [../packages/core/src/linkedin-rules.ts](../packages/core/src/linkedin-rules.ts) cuts LinkedIn's section that holds the first and third before the extension sends a posting);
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
- A company named like a work-type badge or a board the handlers route on (Remote, LinkedIn, Indeed; `PROTECTED_NAMES`) is never replaced, because the handlers read those words.
- Write the test against the scrubbed page, its mock names and its random job ids.

### Job ids

A job id leads back to the real posting, company and all, so every id in a posting link is swapped for a random one of the same shape: digits stay digits, hex stays hex, letters keep their case, a UUID keeps its dashes and version.

- The random id is a hash of the real one, so a posting keeps one id across every fixture and test.
- Its last three characters are a check over the rest (`CHECK_LENGTH`). That is how a second run, and the guard, tell a random id from a real one; a real id passes by chance about once in a thousand.
- Digit and hex ids shorter than eight characters grow to eight (`MIN_PLAIN_ID_LENGTH`). Three check digits would leave a four-digit id one random digit, so postings would share ids; grown, a real short id can never pass for a random one.
- A four-digit id changes only inside links, because the same digits in the prose may be a year or a count.
- The scrubber finds ids in posting links (a `/jobs/`-style segment, a `<title>-at-<company>` slug, a jobs or careers host, a `jk`/`jobId`/`currentJobId`/`gh_jid` parameter, the page's own source or canonical URL) and in `data-job-id`, `data-jk`, `urn:li:jobPosting` and `jobId` fields. An id written only in prose is not found.

### llm-bench cases

[llm-bench/mine-log-cases.ts](llm-bench/mine-log-cases.ts) surfaces real postings from `data/debug-*.log`, and a case copied from it still needs the scrub. Bench bodies glue page text together ("Skip to main contentAcmeBackend Engineer"), so replace each case's employer and people by hand as well.

## Workday discovery and filtering

- Every tenant is `<tenant>.wd<N>.myworkdayjobs.com/<locale?>/<site>`, and the CXS API needs both halves. Certificate transparency lists 93 wildcards (`*.wd5.myworkdayjobs.com`) and no tenant, so `discover-workday.ts` reads Common Crawl's index, whose crawled pages pair the host with the site slug.
- Workday full-texts the description and ANDs a multi-word `searchText`. On NVIDIA "visa" hits 72 and "sponsorship" 1, yet "visa sponsorship" hits 0, so `filter-workday.ts` searches conjunctions.
- Single terms match store roles: "react" alone returns 9,217 of CVS's 19,546 openings, led by Pharmacy Technician, and "front-end" returns 1,086 Dollar Tree store roles. "react typescript" returns 4, 1 and 0.
- The list response collapses locations to "6 Locations" and carries no description, and a document-level AND of "react remote" proves only that both words appear somewhere, so each match's own posting is fetched (description, `location`, `additionalLocations`, `country`).
- Facets are set per tenant: NVIDIA exposes locationHierarchy2 "Location Type" [Office/Remote], Watts Water calls it `remoteType`, Motorola `locationCountry`, and Baker Tilly publishes neither.

## research/

One-off experiments that no package or script imports: [origin_test.ts](research/origin_test.ts) (where a comment's author writes from, by model) and [find-dependents.ts](research/find-dependents.ts) (the companies that depend on a given set of open-source packages, `pnpm find-dependents`). Each says so in its header; nothing here runs in the bot.

`origin_test.ts` scored best with z-ai/glm-5.3-flash at temperature 0.4, 41/60 over three runs. Two prompt parts carry that score: without the fluent-bilingual transfer tier (7.a2), Israeli English scores 0/5, and without the anti-default rule every fluent text is answered "United States". Kaplan's 1966 shapes, in full and trimmed, both scored worse: a 90-word comment has no paragraph movement to read, and the "Oriental gyre" framing alone cost China 9/15 -> 6/15.
