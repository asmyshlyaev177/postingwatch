# Site health

The per-site verdict the dashboard's Site health dialog shows: is each board's listing still giving job links, are its posting pages loading, and is its handler still finding the description. Read-side only: the fetcher's [site-health.ts](../../../fetcher/src/site-health.ts) writes the listing streaks and walls to `data/site-health.json`, its [handler-health.ts](../../../fetcher/src/handler-health.ts) writes the per-field streaks to `data/handler-health.json`, and the detail-parse signals are read off `jobs.facts` in the store. `GET /api/site-health?days=` serves the report, `GET /api/handler-health` the "Markup changed" section, and `GET /api/health` the degraded-site banner.

| Concern | Where |
| --- | --- |
| the zero-link streak and the wall per listing, `degradedSites` for the banner | [site-health.ts](./site-health.ts) |
| per-posting detail-parse signals and their per-site counts, off `jobs.facts` | [parse-quality.ts](./parse-quality.ts) |
| the per-site verdict: both of the above, the thresholds, the sample postings | [site-report.ts](./site-report.ts) |
| the problem names, `SITE_PROBLEMS`; imports nothing, since the dashboard bundles it | [site-problems.ts](./site-problems.ts) |
| what counts as a loaded page, shared with the fetcher, which has no store open | [page-kind.ts](./page-kind.ts) |
| per-handler field streaks and the drift rule | [handler-health.ts](./handler-health.ts) |
| the `/api/health` body: degraded sites, model outage, `needsSetup` | [api-health.ts](./api-health.ts) |

## Changing things

| To | Edit | Then run |
| --- | --- | --- |
| add a detail-parse signal | `JobSignals` and `jobSignals` in [parse-quality.ts](./parse-quality.ts); its per-site count in `SiteParseQuality` and `siteQuality`; a `SampleKind` in [site-report.ts](./site-report.ts) when the dialog should open the postings behind it | `pnpm vitest run packages/core/tests/health` |
| change a parse threshold | `MAX_UNLOADED_SHARE`, `MAX_UNPARSED_SHARE`, `MIN_SAMPLE` or `LISTING_STALE_MS` in [site-report.ts](./site-report.ts) | same |
| change what counts as a parsed description | `MIN_PARSED_DESCRIPTION_CHARS` in [page-kind.ts](./page-kind.ts); the fetcher's handler streaks read the same constant | `pnpm test` |
| change the zero-link streak that flags a listing | `SITE_HEALTH_ZERO_RUNS` in `settings.jsonc` (default 2) | restart the API |
| add a problem name | `SITE_PROBLEMS` in [site-problems.ts](./site-problems.ts); the rule in `listingProblems` or `parseProblems` in [site-report.ts](./site-report.ts); its label in `PROBLEM_LABEL` in the dashboard's [SiteHealth.tsx](../../../dashboard/src/components/SiteHealth.tsx), which typecheck demands for every name | `pnpm vitest run packages/core/tests/health`, `pnpm typecheck` |
| change the drift rule | `MIN_MISSED_PAGES`, `MIN_MISSED_RUNS`, `CHANCE`, `MIN_HISTORY_PAGES` in [handler-health.ts](./handler-health.ts) | `pnpm drift-backtest --db <copy of the store>` before and after, then `pnpm vitest run packages/core/tests/health/handler-health.test.ts` |
| watch another field for drift | `PARSED_FIELDS` in [handler-health.ts](./handler-health.ts), then `ANSWERS_FOR` and `hasField` in the fetcher's [handler-health.ts](../../../fetcher/src/handler-health.ts) | `pnpm test` |
| make a field required for one handler | `requiredFields` on that handler in `packages/fetcher/src/handlers/<board>.ts` | `pnpm test` |
| stop watching a field whose absence says nothing of the markup: the board never shows it, or shows it only on the postings it copies from some boards | `unwatchedFields` on that handler; the next run drops its stored record and any flag with it | `pnpm test` |
| change what `/api/health` reports | `readHealth` in [api-health.ts](./api-health.ts) and the `health` schema in the API's [contract.ts](../../../api/src/contract.ts) | `pnpm vitest run packages/core/tests/health packages/api`, `pnpm typecheck` |
| read the report in the terminal | `pnpm handler-quality [--days N] [--site <name>]`: N defaults to `MAX_AGE_DAYS`, the dashboard's window, 0 is all time; `--site` lists the loaded pages behind a row | |

## Detail-parse signals

The listing streak watches only for zero job links, so a handler that returns the company blurb, or nothing, passes every listing check; three non-engineering workatastartup roles once passed the classifier on a 500-char blurb. The signals catch that. Nothing is recorded twice: `jobs.facts` keeps every posting's title, description and page text, and SQLite extracts the lengths and flags, so a window of thousands of rows never parses page text in JS.

Each posting reads as one page kind (`pageKindOf`):

| kind | rule | whose matter |
| --- | --- | --- |
| `status` | `skipClassification`: the Welcome to the Jungle match digests | nobody's: vouched for, never parsed |
| `unloaded` | `botWall`, or no parsed description and page text under `RELEVANCE_MIN_CHARS`, the classifier's unhydrated-page floor | the fetch: walls, login shells, not-found pages |
| `unparsed` | loaded, description under `MIN_PARSED_DESCRIPTION_CHARS` (200), the classifier's own floor | the handler's description selector |
| `parsed` | not walled, description at 200+ whatever the page length (the classifier always reads one); judged when the title has a content word to look for | which element the handler picked |

`judged` can sit well under `parsed`: a title like "Software Engineer" has no content word, so read title-missing against `judged`.

### The bands `pnpm handler-quality` prints against

Measured 2026-09-23 with `pnpm handler-quality --days 0`, sites with 10+ postings:

| signal | broken handler | every other site |
| --- | --- | --- |
| title-missing: no title word in the parsed description | workatastartup 71% (the blurb) | 0–15% |
| no-desc: `unparsed` over loaded pages | Indeed 67%: its selector stopped matching (30 of 30 pages had a description one day, 0 of 21 two days later) while JSON-LD held every one | 0–4% |
| desc/text: median description ÷ page text | workatastartup 0.10 | 0.35–0.98, forcepull 0.19 |
| unloaded over fetched | arc.dev 31 of 42: logged in, but read before the posting rendered, and parallel tabs drew HTTP 429s that kept the page a shell | 0–12%, Google the 12% |

## The verdict

`site-report.ts` names a problem per site. A share is read only past `MIN_SAMPLE` (5) pages, so one bad page in two is not a broken handler.

| problem | rule |
| --- | --- |
| `auth-wall`, `bot-wall` | the last fetch of the listing landed on a login page, or a CAPTCHA the solver could not clear; wins over the two below |
| `no-job-links` | zero-link streak at or past `SITE_HEALTH_ZERO_RUNS` (2), the banner's own rule |
| `listing-stale` | last job links over 3 days behind the newest working listing |
| `pages-unloaded` | unloaded over 30% of fetched postings (status-only left out) |
| `description-unparsed` | unparsed over 25% of loaded pages |

- Title-missing is a count with sample links, never a problem. Postings that never repeat their title tripped it at 30%: whoishiring.io read 40% (2026-10-10, `pnpm handler-quality --days 7`) with descriptions at 0.80 of the page text. A handler returning the blurb still shows as a high count beside a low desc/text.
- A wall is recorded because the streak cannot see one: a walled run never counts toward it. Every Indeed search once landed on `secure.indeed.com/auth` while the report read Indeed as fine, and `listing-stale` would have taken three days. The wall stays through an erroring run and clears on the first run that gets past it. It is kept per hostname, so one walled search out of a site's four walls the site: that search's postings are lost either way.
- `listing-stale` is what an erroring listing shows as, or a wall the fetcher does not detect. It is read against the newest working listing, never the clock, so a week without a fetch flags nothing.
- Sites with a problem sort first, then by postings. The first five postings behind each count travel with the report, so the dialog can open them.
- Each parse problem carries its share in `shares`, the number its threshold was read on. The dashboard's Mark read compares it rather than a count, so the formulas stay in one place.

## Markup drift

A board's markup change leaves its pages loading and one field missing, page after page, while the site report's per-site shares dilute it: the Google and ATS listings feed a dozen handlers each. So drift is kept per handler and per field, from the facts each loaded page gave its handler. Field streaks rather than declared selectors: anchors would need ~35 lists kept in step with the parsers. The verdict reaches the dashboard dialog only, never the banner or Telegram.

| rule | value |
| --- | --- |
| watched fields | `PARSED_FIELDS`: company, posted, description (200+ chars), work type, location, each only where the handler has the hook |
| left out | the generic handler: it reads hundreds of unrelated boards |
| required field (`SiteHandler.requiredFields`) | flagged at 8 loaded pages in a row without it, from 2+ fetch runs; each such page also logs `scraperWarnFieldNotParsed` |
| optional field | no per-page warning; flagged at max(8, the streak its own hit rate makes a 1-in-10,000 chance), once it has 20+ pages of history with a hit among them |
| hit rate | pages before the current streak, scaled down past 500 so the board's present mix weighs most |
| record | per handler, and apart per listing that found its pages when that is another handler's (`indeed via google`): Indeed's remote search had a work type on 77% of pages, the onsite postings Google's sweep found there none, and 10 of those in a row flagged a handler that was fine |
| verdict | read at each run's end, logged once as `handlerDriftFlagged` and `handlerDriftCleared`; cleared by the next page with the field |

Backtested 2026-10-03 on a store of 10,497 postings (2026-09-19 to 10-03, runs approximated by 20-minute gaps, 155 of them), verdicts read at run ends:

| setting | flagged |
| --- | --- |
| 8 pages, 1 in 1,000 (shipped) | workatastartup twice and Indeed's description and location once; nothing else |
| 5 pages | also a weworkremotely batch without dates |
| 12 pages | missed workatastartup's two-day breakage |
| 1 in 20 | also LinkedIn work type and weworkremotely company batches; 1 in 100 was the first clean level |

Replayed 2026-11-24 with `pnpm drift-backtest --db <copy>` over the 18,153 loaded pages that name their handler (2026-10-24 to 11-24, 139 runs):

| setting | flagged |
| --- | --- |
| 1 in 1,000 | Indeed 10-30 and remotefirstjobs 11-16, both fixed within hours; arc `posted` 11-09, whose date pattern skipped "a day ago"; findwork location and a wellfound batch without the "Remote Work Policy" field (9 pages at 54%) |
| 1 in 10,000 (shipped) | all but the wellfound batch; 1 in 100,000 the same |
| 1 in 1,000,000 | also missed arc |

findwork's location left the watch (`unwatchedFields`) because no setting clears it: findwork shows one only on postings copied from HN Community (39 of 60) and Berlin Startup Jobs, never on WeWorkRemotely's (0 of 83), and HN's come in a burst after each month's thread.

A record begun before the per-listing split (2026-10-11) still holds the pages other listings found, until 500 newer pages dilute them. On 2026-11-16 `greenhouse` work type read 61% from that history against its own listing's 24% (store, `site='my.greenhouse.io'` since the split), so 12 misses flagged it; deleting that field's entry from `data/handler-health.json` rebuilt it from the listing's own pages.
