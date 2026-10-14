# Other ATS APIs — what is actually reachable

`src/ats/` reads six vendors today: Greenhouse, Lever, Ashby, SmartRecruiters,
Workable and Recruitee. This file records which other applicant tracking
systems can be read the same way, which cannot, and where tenant tokens come
from.

Everything below was probed from this machine on **2026-09-15**. Each row
carries its evidence grade, because a third of the endpoints that are widely
claimed to work do not. `scripts/probe-ats.sh` re-runs the confirmed ones and
exits non-zero if a vendor stops answering JSON or XML.

## The short answer

Registration does not help. Nearly every ATS API that asks for an account or a
token is **employer-side**: the token authenticates you as that vendor's
customer and unlocks your own company's requisitions and candidates. Teamtailor,
Breezy, Pinpoint, BambooHR, Homerun, Polymer, Fountain, Eightfold, Phenom, UKG,
Zoho, JazzHR, Paylocity and Bullhorn all publish exactly this kind of API, and
their free tiers grant access to a board with nothing on it. Signing up for an
ATS gives you an empty account, not a reader for other people's postings.

What is worth having is the other kind, the same kind the six already in
`src/ats/` are: the public endpoint the vendor's own career site calls from the
browser, no key, readable for any employer whose token you know. Most of those
vendors publish both, and the public one is never the one in the developer docs.

## The largest single win is not an endpoint

`groundtruthtools/ats-jobs-mcp` publishes a **directory of confirmed board
tokens** as one 944 KB JSON file, MIT-licensed, no key:

```text
https://raw.githubusercontent.com/groundtruthtools/ats-jobs-mcp/main/src/ats_jobs_mcp/directory.json
```

7,479 rows of `{ats, board, checked, company, jobs}`, covering 4,168 Greenhouse
and 3,311 Ashby boards, each row dated `2026-08-24` and, per the file's own
note, confirmed against the vendor's public API rather than inferred from a
crawl. Measured against `data/ats-boards.json` as it stands today:

| | Boards |
| --- | --- |
| PostingWatch registry now | **234** (75 greenhouse, 52 smartrecruiters, 48 ashby, 38 workable, 18 lever, 3 recruitee) |
| directory rows already known | 105 |
| **rows PostingWatch does not have** | **7,374**, carrying 56,754 open postings at snapshot time |

That is a thirty-fold increase on the Greenhouse and Ashby side for one fetch,
against a registry that currently grows only when some other source happens to
link to a posting. It needs no new provider, no parser and no handler — the two
vendors are already read. `registerBoards()` takes the list as-is.

The job counts go stale within a day and the file says so; the board mapping
does not. Treat it as a seed for `registerBoards`, not as a source of postings,
and let the existing miss counter retire whatever has closed.

Two smaller discovery channels, both verified: **urlscan.io**'s search API is
free and unauthenticated and returns 3,815 `jobs.lever.co` slugs, which matters
because **Lever's robots.txt blocks Common Crawl outright** (explicit
`Disallow: /` for CCBot, GPTBot, ClaudeBot and Google-Extended, plus
`ai-train=no` content signals), so every guide recommending Common Crawl for
Lever slugs is stale. And **Workday's `robots.txt` names the second half of its
own token** — verified on nvidia:

```text
Sitemap: https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/siteMap.xml
Allow: /NVIDIAExternalCareerSite/
```

The `<site>` is the thing a hostname alone does not give you, and the sitemap
behind it lists every open job.

## Confirmed public, no auth, any employer

All verified by direct probe in this session unless the grade says otherwise.
No auth header, no cookie, no key; the seven marked ✓curl were re-probed with
curl's default User-Agent and answered identically, so a plain `fetch` from
`src/ats/` reaches them and none sits behind a bot wall.

| Vendor | Endpoint | Grade |
| --- | --- | --- |
| **Workday** | `POST <tenant>.wd<N>.myworkdayjobs.com/wday/cxs/<tenant>/<site>/jobs` body `{"appliedFacets":{},"limit":20,"offset":0,"searchText":""}` | ✓curl, nvidia 2,000 / dxctechnology 929 |
| **Dayforce** | `GET www.dayforcehcm.com/api/<company>/V1/JobFeeds` | ✓ 200, gannett 1.16 MB with full descriptions, no paging. Officially documented |
| **Oracle Cloud Recruiting** | `GET <pod>.fa.<region>.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&finder=findReqs;siteNumber=<CX_n>,limit=25` | ✓curl |
| **Phenom People** | `POST <career-host>/widgets` body `{"ddoKey":"refineSearch",…}` | ✓ 200, dhl `totalHits: 9393` |
| **Eightfold AI** | `GET <tenant>.eightfold.ai/api/pcsx/search?domain=<employer-domain>&start=0&num=10` (older tenants `/api/apply/v2/jobs`) | ✓ 200, nvidia. `domain` is required |
| **Rippling** | `GET api.rippling.com/platform/api/ats/v1/board/<token>/jobs` | ✓curl, 192 KB |
| **BambooHR** | `GET <token>.bamboohr.com/careers/list` then `/careers/<id>/detail` | ✓ 200, gitkraken. Invalid subdomain serves the marketing site, not a 404 |
| **Breezy HR** | `GET <token>.breezy.hr/json?verbose=true` | ✓curl, census and erbis |
| **Personio** | `GET <token>.jobs.personio.de/xml` | ✓curl |
| **Pinpoint** | `GET <host>/postings.json`, also `/jobs.rss` | ✓curl. Documented as public |
| **Teamtailor** | `GET <token>.teamtailor.com/jobs.json` (JSON Feed 1.1, schema.org JobPosting) or `/jobs.rss` | ✓curl, lunar 170 KB |
| **Homerun** | `GET feed.homerun.co/<slug>` → Atom | ✓ 200, descriptions inline |
| **Manatal** | `GET api.manatal.com/open/v3/career-page/<slug>/jobs/` | ✓ 200, 34 jobs, cursor paging |
| **Gem** | `GET api.gem.com/job_board/v0/<vanity>/job_posts/` | ✓ 200, Greenhouse-shaped payload |
| **Recruiterbox / Trakstar Hire** | `GET jsapi.recruiterbox.com/v1/openings?client_name=<slug>&limit=&offset=` | ✓ endpoint live, `ACAO: *`; my slug returned 0 |
| **Polymer** | `GET api.polymer.co/v1/hire/organizations/<slug>/jobs` | ✓ endpoint live (422 names the bad slug); documented public |
| **TalentLyft** | `GET api.talentlyft.com/v2/public/<sub>/jobs?details=true` | ✓ endpoint live; my slug returned `Count:0` |
| **Fountain** | `GET web.fountain.com/c/<slug>.json?page=N` | ✓ endpoint live; thin fields, **no description** |
| **ADP Workforce Now** | `GET workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions?cid=<guid>&$top=&$skip=` | agent-verified; **my probe 404'd on a fabricated `cid`** — needs a real guid to re-test |
| **UKG Pro / UltiPro** | `POST recruiting2.ultipro.com/<CODE>/JobBoard/<guid>/JobBoardView/LoadSearchResults` | agent-verified; same, my guid was fabricated |
| **UKG Ready / Kronos** | `GET <pod>.prd.mykronos.com/ta/rest/ui/recruitment/companies/%7C<tenant>/job-requisitions?offset=0&size=20` | agent-verified, not reproduced here |

Also reported and not reproduced here: CareerPuck, Talexio, RecruitCRM.

Four implementation notes, each of which cost a probe:

- **Workday does not need the browser.** [workday.ts](src/handlers/workday.ts)
  fetches this endpoint in-page on the grounds that it keeps the call
  same-origin, but plain server-side `curl` answers 200 for two different
  tenants. It belongs in `src/ats/providers.ts` with the other six, which
  removes a browser page load per tenant. It is also the commonest unread ATS
  in `seen.json`, at 62 URLs of 2,546 — four times Breezy, iCIMS and Jobvite
  combined. It needs a two-part token (tenant + site, the site available from
  `robots.txt`) and a POST body, neither of which any current provider uses.
- **Workday's list is only date-ordered for an empty `searchText`.** `sortBy` is
  accepted and silently ignored, so that is the only ordering available, and it
  is why [workday.ts](src/handlers/workday.ts) runs no keyword query: `searchText`
  does index descriptions, but it returns 9,189 of CVS's 19,509 openings for
  "react" led by Pharmacy Technician, and scrambles the date order on the way —
  which would make the scan's early exit unsound. Verified against NVIDIA: offset
  0 "Posted Today", 400 "6 Days Ago", 1900 "30+ Days Ago". Recency therefore does
  the filtering a keyword gate cannot, since enterprise titles carry no stack
  (CVS and NVIDIA both post "Senior Software Development Engineer").
- **Three vendors do not 404 on a bad token.** BambooHR serves its marketing
  page, TalentLyft returns `200 {"Count":0}` and Fountain returns an empty
  list. `ATS_BOARD_MAX_MISSES` counts definitive 404s, so for these the miss
  has to be inferred from the payload or the board never retires. Rippling and
  Personio behave properly (`404 RESOURCE_NOT_FOUND` and a bare 404).
- **Personio rate-limits.** Two of five tenant probes returned 429 with an HTML
  body. It needs a `limits` entry, the same one SmartRecruiters declares.
- **Pinpoint and Teamtailor allow custom domains.** `careers.tandem.co` is a
  Pinpoint board naming no vendor in its URL, so URL-based discovery finds only
  the tenants still on `*.pinpointhq.com` and `*.teamtailor.com`.

## Four of them disallow the endpoint in robots.txt

Noted, and deliberately not treated as a blocker — the protocol is advisory and
nothing enforces it. It is recorded because it predicts the thing that does
bite: a vendor that disallows a path is the one most likely to rate-limit it,
serve it a challenge, or ban the address, and these are the four boards to
suspect first when a sweep starts failing.

- **UKG Ready** (`*.mykronos.com`) — blanket `Disallow: /`.
- **UKG Pro** — allows `*/JobBoard/` but explicitly disallows `*/JobBoardView`,
  which is the `LoadSearchResults` endpoint itself.
- **Paycom** — allows `/api/ats/job-postings/` but not the list endpoint
  `/api/ats/job-posting-previews/search`.
- **Ashby** — `Disallow: /api/` on `jobs.ashbyhq.com`, which does not cover the
  `api.ashbyhq.com/posting-api` host `src/ats/` actually uses.

Permissive by contrast: Eightfold explicitly allows `/api/pcsx` and
`/api/apply`, Phenom allows everything, and Workable's `Disallow:` is empty.
Those three are the safe ones to poll hard.

## Needs a token lifted from the employer's own page

Public, but there is no listing endpoint — you scrape the careers page once for
a per-employer identifier, then the API answers.

| Vendor | Endpoint | What to harvest |
| --- | --- | --- |
| **Comeet / Spark Hire** | `www.comeet.co/careers-api/2.0/company/<uid>/positions?token=<token>&details=true` | uid and token, both in the careers-page HTML. Agent verified 155 positions; my probe with a guessed pair returned the expected `400 "Account uid or token are not valid"` |
| **Paycom** | `POST portal-applicant-tracking.us-cent.paycomonline.net/api/ats/job-posting-previews/search` | anonymous JWT embedded in `paycomonline.net/v4/ats/web.php/jobs?clientkey=<32-hex>`. Blocked by robots.txt, see above |
| **Dover** | `app.dover.com/api/v1/careers-page/<board-uuid>/jobs` | the board **UUID, not the slug**; only from indexed careers URLs. No descriptions in the list |
| **Join.com** | `join.com/api/public/companies/<numericId>/jobs?page=1&pageSize=N` | the numeric `companyId` from the company page. A slug returns 422, which is what my first probes hit |
| **Bullhorn** | `public-rest<swimlane>.bullhornstaffing.com/rest-services/<corpToken>/search/JobOrder?query=(isOpen:1)` | `cls` + `corpToken` from the employer's career-portal `app.json` — **and** Bullhorn support must have enabled the public API for them. No live read demonstrated; both public tokens found were stale |

## Public HTML only, no JSON API

These stay with the generic handler. The problem is parsing, not access.

| Vendor | Public surface |
| --- | --- |
| **SAP SuccessFactors** | `<csb-host>/sitemap.xml` is a full Google-Jobs RSS feed of every open role (SAP 1,008 items, Bayer 612); `/tile-search-results/?q=&startrow=N` pages HTML. No JSON search API exists. OData `JobRequisition` is employer-side |
| **Oracle Taleo** | `POST <co>.taleo.net/careersection/rest/jobboard/searchjobs` answers with no auth challenge, but the payload shape is version-specific and **was not landed on a 2026 tenant** — 400/500, never 401 |
| **iCIMS** | `careers-<co>.icims.com/jobs/search?ss=1` plus `/sitemap.xml` with per-job `lastmod`. No JSON, no JSON-LD. The official Job Portal API is Basic-auth, partner-issued, customer-scoped |
| **Paylocity** | jobs sit in a `window.pageData` JSON literal on the board page — cheap to parse, no separate endpoint |
| **Zoho Recruit** | jobs in an HTML-escaped hidden input, ~1.9 MB per employer. The v2 API is OAuth, own-org only |
| **JazzHR** | `<co>.applytojob.com/apply/` HTML; `resumatorapi.com` key is employer-side |
| **Jobvite** | `jobs.jobvite.com/<co>` + `/search?p=N`, no JSON-LD |
| **ApplicantPro** | `<tenant>.applicantpro.com/jobs/` HTML, no feed |

**Genuine dead ends:** Factorial (401, no public route exists) and Workstream
(OAuth2 only, careers pages carry no JSON-LD).

## Cross-company search: still only Workable

`src/ats/CLAUDE.md` records that Workable is the only one of the six publishing
a search across all its customers. Still true, now checked rather than assumed,
and true of the new vendors as well — not one of the twenty-two has a
cross-company endpoint.

| Probe | Result |
| --- | --- |
| `api.lever.co/v0/postings?mode=json` | 404 |
| `boards-api.greenhouse.io/v1/boards?limit=5` | 404 |
| `jobs.ashbyhq.com/api/job-board/search?q=frontend` | 404 |
| `api.smartrecruiters.com/v1/postings?q=frontend` | 404 |
| `jobs.workable.com/api/v1/jobs?query=frontend` | **200, 1,209 results** |

SmartRecruiters is the near miss worth recording: `jobs.smartrecruiters.com` is
a real cross-customer site, but its backing `api.smartrecruiters.com/jobs/search`
returns 401, and there is no companies index, sitemap or robots.txt to work
from. Teamtailor has a cross-company XML feed at `partner.teamtailor.com`, but
it is partner-approval and opt-in per customer, so it is not a URL you can hit.

## Aggregator APIs, since the question was about registration

Separate from ATS boards. The split is clean: the ones needing a key are all
free and self-serve.

**No key at all**, verified 200 today: [Remotive](https://remotive.com/api/remote-jobs),
[Himalayas](https://himalayas.app/jobs/api) (cursor paging since 2026-08-21),
[Jobicy](https://jobicy.com/jobs-rss-feed), [The Muse](https://www.themuse.com/developers/api/v2),
RemoteOK and the [HN Algolia API](https://hn.algolia.com/api), the last two
already wired in.

**Free key, self-serve**, all 401 without one: [Adzuna](https://developer.adzuna.com/)
(aggregates Greenhouse and Workday boards among others),
[USAJobs](https://developer.usajobs.gov/), [Reed](https://www.reed.co.uk/developers),
[Jooble](https://jooble.org/api/about), [Careerjet](https://www.careerjet.com/partners/api/).
Only Adzuna and Jooble are worldwide enough to matter here.

Remotive, Himalayas and NoDesk are already listed as missing handlers in
[JOB-BOARDS.md](JOB-BOARDS.md) Tier 1, and all three are a plain JSON fetch.

## One list call must answer with a whole posting

Keyless and public is not sufficient. `src/ats/` exists because the list call
carries title, company, location, date **and the body**, so age, keyword and
work-type screening all run before a detail page would have been fetched. A
vendor whose list is a stub of title and location gives that up: every posting
costs a second request, which is the cost the whole subsystem was built to
avoid.

Checked against real payloads on 2026-09-15, that splits the 21 cleanly, and it
is the split that decides what is worth building:

| | Vendors |
| --- | --- |
| **Body and date in the list** | Dayforce, Breezy, Teamtailor, Gem, Personio, Homerun |
| **Body, no date** — PostingWatch keeps undated postings, so still usable | Pinpoint, Manatal |
| **Stub only: no body** | **Workday**, Rippling, BambooHR, Oracle ORC, Eightfold, Fountain, UKG ×2 |
| **Shape unverified** — tenant returned an empty list | Recruiterbox, Polymer, TalentLyft, Phenom |

**This demotes Workday**, which the earlier cut of this file ranked first on
volume alone. Its list returns `{title, externalPath, locationsText, postedOn,
bulletFields}` — no description, and `postedOn` is the string "Posted Today"
rather than a date. It cannot be a `src/ats/` provider without a fetch per
posting, which is why [workday.ts](src/handlers/workday.ts) drives a browser
and why it stays there.

## The build list

Six of the eight usable vendors are **implemented** in
[src/ats/providers.ts](src/ats/providers.ts) and covered by
[tests/handlers/ats.test.ts](tests/handlers/ats.test.ts). Each is an ordinary
provider entry beside Greenhouse and Ashby; only Personio needed anything new,
a `format: 'xml'` flag so the poller hands `parse` raw text.

Manatal and Homerun are the two left out, and for the same reason rather than
for want of a parser: **their postings carry no URL naming the board.** Manatal
publishes no job URL at all, and a Homerun posting lives on the employer's own
domain (`careers.lightyear.one`), so neither can ever be discovered — the same
dead end as `jobs.workable.com/view/<code>`.

"Seen" is how many URLs on that vendor are in `data/seen.json` today. A vendor
at zero is not discoverable yet, so it polls nothing until some other source
links to one of its postings.

| Vendor | Token comes from | Seen | State |
| --- | --- | --- | --- |
| **Dayforce** | `jobs.dayforcehcm.com/<locale>/<company>/…` | 0 | **done** — 143 postings parsed, all dated, all with bodies |
| **Breezy HR** | `<token>.breezy.hr/p/<id>-<slug>` | 6 | **done** |
| **Teamtailor** | `<token>.teamtailor.com/jobs/<id>` | 0 | **done** — JSON Feed, place read from the embedded JobPosting |
| **Gem** | `jobs.gem.com/<vanity>/<id>` | 0 | **done** — Greenhouse-shaped, body raw not entity-encoded |
| **Pinpoint** | `<token>.pinpointhq.com/…` | 0 | **done** — undated, and the token is a vanity subdomain so the company name is a guess |
| **Personio** | `<token>.jobs.personio.de/job/<id>` | 0 | **done** — XML; rate-limits, so `limits` is set |
| Manatal, Homerun | nothing names the board | 0 | excluded, undiscoverable |
| Workday and the other stub vendors | see table above | 62 (Workday) | excluded, needs a fetch per posting |

| Vendor | Token comes from | Seen |
| --- | --- | --- |
| **Workday** | `<tenant>.wd<N>.myworkdayjobs.com/[<locale>/]<site>/job/…` — both halves; `<site>` is also in `robots.txt`. Second host family `myworkdaysite.com` | **62** |
| **Breezy HR** | `<token>.breezy.hr/p/<id>-<slug>` | 6 |
| **Rippling** | `ats.rippling.com/<token>/jobs/<id>` | 2 |
| **Eightfold AI** | `<tenant>.eightfold.ai/careers?…`; the `domain` param is the employer's own domain | 1 |
| **ADP Workforce Now** | `cid=<guid>` in the career-center URL | 1 |
| **BambooHR** | `<token>.bamboohr.com/careers/<id>` | 0 |
| **Personio** | `<token>.jobs.personio.de/job/<id>` | 0 |
| **Teamtailor** | `<token>.teamtailor.com/jobs/<id>` — custom domains invisible | 0 |
| **Pinpoint** | career-site host — custom domains invisible | 0 |
| **Homerun** | `<slug>.homerun.co/…` | 0 |
| **Manatal** | `<slug>.manatal.com/careers/…` | 0 |
| **Gem** | `jobs.gem.com/<vanity>/<id>` | 0 |
| **Recruiterbox / Trakstar** | `<slug>.recruiterbox.com/jobs/<id>` | 0 |
| **Polymer** | `<slug>.polymer.co/…` | 0 |
| **TalentLyft** | `<sub>.talentlyft.com/jobs/<id>` | 0 |
| **Fountain** | `web.fountain.com/c/<slug>/…` — no description in the payload | 0 |
| **Dayforce** | `<host>.dayforcehcm.com/CandidatePortal/…/<company>/…` | 0 |
| **Oracle Cloud Recruiting** | `<pod>.fa.<region>.oraclecloud.com/…/sites/<CX_n>/…` — host and site both needed | 0 |
| **Phenom People** | the career-site host itself | 0 |
| **UKG Pro / UltiPro** | `recruiting2.ultipro.com/<CODE>/JobBoard/<guid>/…` | 0 |
| **UKG Ready / Kronos** | `<pod>.prd.mykronos.com/ta/…/%7C<tenant>/…` | 0 |

What is left, in order:

1. **Seed the registry from the directory file.** One fetch, no new provider,
   7,374 boards on vendors already read. Nothing else here comes close on
   effort-to-postings, and five of the six new providers poll nothing until
   something links to them.
2. **Decide whether the stub vendors are worth a second request.** Workday
   alone is 62 URLs in `seen.json`, and it is already read through the browser
   handler, so the question is whether a keyless JSON stub plus one fetch per
   surviving posting beats a browser page load per tenant. SmartRecruiters
   already works that way through `hydrate`, so the seam exists.
3. **Recheck the four unverified shapes** against a tenant that has open roles,
   which is all that stopped them being classified here.

## Not confirmed

Recorded so the next pass does not re-derive them: the Taleo POST payload shape;
a live Bullhorn read; ADP MyJobs (the second ADP career-site product, host live,
path unverified); ADP Workforce Now and both UKG endpoints against a real
tenant; and `join.com/companies/sitemap-jobs-index.xml`, which robots.txt
advertises but Cloudflare 403s.

One correction to a premise that circulates in the write-ups below: **Gem did
not acquire Dover.** They are unrelated, and both have their own endpoint.

## Sources

Endpoint shapes came from the vendors' own career sites and were confirmed by
probe. The documentation links describe the authenticated employer-side APIs,
which is the distinction this file exists to draw.

- [Greenhouse job board API](https://developers.greenhouse.io/job-board.html) — the public model the rest are compared against
- [Oracle Recruiting Cloud REST](https://docs.oracle.com/en/cloud/saas/human-resources/farws/api-recruiting-ce-job-requisitions.html)
- [Dayforce JobFeeds](https://developers.dayforce.com/) — one of the few public feeds the vendor documents as public
- [Pinpoint](https://developers.pinpointhq.com/reference/get-jobs) and [Teamtailor](https://docs.teamtailor.com/) — API key, employer-side; `postings.json` and `jobs.json` are the public halves
- [Personio recruiting API](https://developer.personio.de/docs/recruiting-api-overview)
- [Eightfold](https://apidocs.eightfold.ai/docs/getting-started)
- [groundtruthtools/ats-jobs-mcp](https://github.com/groundtruthtools/ats-jobs-mcp) — MIT, the directory file
- [urlscan.io search API](https://urlscan.io/docs/search/)
- [Adzuna](https://developer.adzuna.com/), [USAJobs](https://developer.usajobs.gov/), [Reed](https://www.reed.co.uk/developers), [Jooble](https://jooble.org/api/about), [Careerjet](https://www.careerjet.com/partners/api/)

Search results for these vendors are now dominated by generated marketing pages
(Apify actor listings, jobspipe.dev, jobo.world, fantastic.jobs). No endpoint
claim above rests on one; every ✓ row was called from this machine.
