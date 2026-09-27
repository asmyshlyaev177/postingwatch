# Site health

Read-side modules over what the fetcher and the store already keep. The
fetcher's own `site-health.ts` writes the streak file this folder reads.

| Concern | Where |
| --- | --- |
| the zero-link streak and the wall per listing (`data/site-health.json`), `degradedSites` for the banner | [site-health.ts](./site-health.ts) |
| per-posting detail-parse signals and their per-site counts, off `jobs.facts` | [parse-quality.ts](./parse-quality.ts) |
| the per-site verdict: both of the above, the thresholds, the sample postings | [site-report.ts](./site-report.ts) |
| the problem names, `SITE_PROBLEMS`; imports nothing, since the dashboard bundles it | [site-problems.ts](./site-problems.ts) |

`GET /api/site-health?days=` serves the report to the dashboard's Site health
dialog. `pnpm handler-quality [--days N] [--site <name>]` prints it: N defaults
to `MAX_AGE_DAYS`, the dashboard's window, 0 is all time, and `--site` lists
the loaded pages behind a row.

## Detail-parse signals

They exist because a handler that returns the company blurb, or nothing, passes
every listing check: the streak watches only for zero job links, and three
non-engineering workatastartup roles passed the classifier on a 500-char blurb
(2026-09-22). Nothing is recorded twice. `jobs.facts` keeps every posting's
title, description and page text, and SQLite extracts the lengths and flags,
so a window of thousands of rows never parses the page text in JS.

Each posting reads as one page kind:

| kind | rule | whose matter |
| --- | --- | --- |
| `status` | `skipClassification`: the Welcome to the Jungle match digests | nobody's: vouched for, never parsed |
| `unloaded` | `botBlocked`, or page text under `RELEVANCE_MIN_CHARS`, the classifier's unhydrated-page floor | the fetch: walls, login shells, not-found pages |
| `unparsed` | loaded, description under `MIN_PARSED_DESCRIPTION_CHARS` (200), the classifier's own floor | the handler's description selector |
| `parsed` | the rest; judged when the title has a content word to look for | which element the handler picked |

Measured 2026-09-23 with `pnpm handler-quality --days 0`, sites with 10+ postings:

| signal | broken handler | every other site |
| --- | --- | --- |
| title-missing: no title word in the parsed description | workatastartup 71% (the blurb) | 0–15% |
| no-desc: `unparsed` over loaded pages | Indeed 67%: its selector stopped matching on 2026-09-20 (30 of 30 pages had a description on 09-19, 0 of 21 on 09-21) while JSON-LD held every one | 0–4% |
| desc/text: median description ÷ page text | workatastartup 0.10 | 0.35–0.98, forcepull 0.19 |
| unloaded over fetched | arc.dev 31 of 42: logged in, but read before the posting rendered, and parallel tabs drew HTTP 429s that kept the page a shell | 0–12%, Google the 12% |

`judged` can sit well under `parsed`: a title like "Software Engineer" has no
content word, so read title-missing against `judged`.

## The verdict

`site-report.ts` names a problem per site. A share is read only past
`MIN_SAMPLE` (5) pages, so one bad page in two is not a broken handler.

| problem | rule |
| --- | --- |
| `auth-wall`, `bot-wall` | the last fetch of the listing landed on a login page, or a CAPTCHA the solver could not clear; wins over the two below |
| `no-job-links` | zero-link streak at or past `SITE_HEALTH_ZERO_RUNS` (2), the banner's own rule |
| `listing-stale` | last job links over 3 days behind the newest working listing |
| `pages-unloaded` | unloaded over 30% of fetched postings (status-only left out) |
| `description-unparsed` | unparsed over 25% of loaded pages |
| `title-missing` | title-missing over 30% of judged descriptions |

A wall is recorded because the streak cannot see one: a walled run never counts
toward it. On 2026-09-27 every Indeed search landed on `secure.indeed.com/auth`
while the report read Indeed as fine; `listing-stale` would have taken three
days. The wall stays through an erroring run and clears on the first run that
gets past it. It is kept per hostname, so one walled search out of Indeed's four
walls the site: that search's postings are lost either way.

`listing-stale` is what an erroring listing shows as, or a wall the fetcher
does not detect. It is read against the newest working listing, never the clock,
so a week without a fetch flags nothing.

Sites with a problem sort first, then by postings. The first five postings
behind each count travel with the report, so the dialog can open them.

Each parse problem carries its share in `shares`, the number its threshold was
read on. The dashboard's Mark read compares it rather than a count, and taking
it from here keeps the formulas in one place.
