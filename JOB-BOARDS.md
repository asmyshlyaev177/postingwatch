# Job boards

What each job board is, how it behaves, and whether PostingWatch reads it. The boards are ranked by how likely they are to list roles open to applicants outside the US and the EU, not by how many jobs they list: a board with 400 US-only postings ranks below one with 20 worldwide ones.

The links search for frontend roles as an example. Change the keyword to use them for another field. Counts carry the date they were read on.

Two questions decide whether a remote posting is open to an applicant abroad:

1. Does it say "US only" or "must reside in", or name the countries it hires in?
2. Does the company engage B2B contractors, or does it only employ through an employer of record (EOR), which covers a fixed list of countries?

## Adding a board

Add the board's listing URL as a line under Settings → Job sites in the dashboard. The generic handler reads JSON-LD, OG tags and common selectors, so many boards need nothing more. A board that hides its jobs behind a click, an infinite scroll or unusual markup needs a handler; the steps are in [packages/fetcher/src/handlers/CLAUDE.md](packages/fetcher/src/handlers/CLAUDE.md).

In the tables, "yes" under "Read" means PostingWatch has a handler for the board or lists it among its known job sites.

---

## Tier 0 — the employer's own ATS

Not a board. PostingWatch polls the public JSON behind employers' Greenhouse, Lever, Ashby, SmartRecruiters, Workable and Recruitee boards directly, so a posting arrives from the company rather than from an index of it.

There is nothing to add by hand: a company enters the rotation the first time any source links to one of its postings.

[ATS-APIS.md](ATS-APIS.md) lists the other vendors that answer the same kind of public, keyless JSON, what each costs to add, which ones are employer-side only, and a free directory of board tokens.

## Tier 1 — worldwide remote boards

| Board | Notes | Read |
| --- | --- | --- |
| [Forcepull](https://forcepull.com/jobs) | JSON-LD postings; the handler drops US-only roles | yes |
| [Himalayas](https://himalayas.app/jobs/react) | each posting lists the countries it hires in; has a public JSON API | no |
| [Remotive](https://remotive.com/remote-jobs/software-dev) | curated, worldwide first, few ghost jobs; has a public JSON API | no |
| [We Work Remotely](https://weworkremotely.com/categories/remote-full-stack-programming-jobs) | large; the region line on each posting says who can apply; the front-end category was empty on 2026-08-24, so the link is the full-stack one | yes |
| [Real Work From Anywhere](https://www.realworkfromanywhere.com/remote-frontend-jobs) | only lists roles with no geographic restriction | yes |
| [Working Nomads](https://www.workingnomads.com/jobs?tag=react) | many contractor roles | yes |
| [Jobgether](https://jobgether.com/talent/matches) | a feed of matches, weighted toward Europe | no |
| [NoDesk](https://nodesk.co/remote-jobs/front-end-development/) | small, curated, worldwide | yes |
| [Remote OK](https://remoteok.com/remote-react-jobs) | high volume, mixed quality | yes |

## Tier 2 — Europe

Most of these boards cover one country, and many postings ask for local residence or work rights. Some companies on them engage B2B contractors from abroad, most often in Poland.

| Board | Country | Notes | Read |
| --- | --- | --- | --- |
| [EU Remote Jobs](https://euremotejobs.com/) | EU-wide | remote roles only | yes |
| [4 Day Week](https://4dayweek.io/react-jobs) | mostly EU and UK | roles with a four-day week | yes |
| [JustJoin.it](https://justjoin.it/job-offers/remote/javascript) | Poland | IT board; B2B contracts are the default | yes |
| [NoFluffJobs](https://nofluffjobs.com/jobs/frontend) | Poland, Czechia | IT board; the salary is always published, B2B rates included | yes |
| [theprotocol.it](https://theprotocol.it/filtry/zdalna;rw?kw=frontend&sort=date) | Poland | Pracuj Group's IT board, Polish and English; 37 Frontend and 75 Fullstack postings offered remote on 2026-10-24, and 6 of 6 postings read offered a B2B contract; behind Cloudflare, so it is read through the browser | yes |
| [Pracuj.pl](https://www.pracuj.pl/praca/frontend;kw/praca%20zdalna;wm,home-office?sc=0&p=3) | Poland | the largest Polish board, every field, Polish and English; 47 remote Frontend postings over 3 days on 2026-10-24, B2B contracts common; behind Cloudflare, so it is read through the browser | yes |
| [Landing.jobs](https://landing.jobs/jobs) | Portugal | explicitly supports contractors from outside the EU | yes |
| [Welcome to the Jungle](https://app.welcometothejungle.com/) | France, EU | needs a signed-in session; PostingWatch reports only that the number of matches changed | yes |
| [Arbeitnow](https://www.arbeitnow.com/remote-jobs) | Germany | has a free API | yes |
| [StartupJobs.cz](https://www.startupjobs.cz/nabidky?klicove-slovo=frontend&pracovni-rezim=remote) | Czechia | startups in every field, Czech and English, small: 23 live postings matched "frontend" and 4 of them offered remote; 14 of 50 postings read from developer searches offered remote, 5 of them remote only (2026-10-24) | yes |
| [Jobs.cz](https://www.jobs.cz/prace/?q%5B%5D=frontend&arrangement=work-mostly-from-home&date=7d) | Czechia | the main Czech board, mostly in Czech; its "mostly from home" filter is an employer tick that hybrid postings carry too, and it listed 1 Frontend and 3 Full stack postings over 7 days (2026-10-24); refuses visitors from some countries, and a Czech VPN exit worked | yes |
| [Reed](https://www.reed.co.uk/jobs/front-end-jobs?workingOption=remote) | UK | UK roles, mostly from agencies: 20 of 24 remote full-stack cards came from one recruiter (2026-10-24) | yes |
| [CV-Library](https://www.cv-library.co.uk/frontend-developer-jobs?posted=3&order=-posted&limit=100) | UK | UK roles, mostly from agencies: 4 of 4 postings read came from recruiters; 20 Frontend Developer and 22 Full Stack Developer postings over 3 days, with no remote filter in the URL (2026-10-24); closed to visitors outside the UK | yes |
| [Totaljobs](https://www.totaljobs.com/jobs/frontend-developer?postedWithin=3&wfh=1) | UK | StepStone's UK board, mostly agencies; 4 Frontend Developer and 8 Fullstack Developer "Work From Home" postings over 3 days, several of them hybrid (2026-10-24); refuses visitors from some countries, and a UK VPN exit worked | yes |
| [IrishJobs](https://www.irishjobs.ie/jobs/work-from-home/frontend?postedWithin=3&sort=2) | Ireland | StepStone's Irish board, the same app as Totaljobs; 9 Frontend and 3 Fullstack "Work From Home" postings over 3 days (2026-10-24); refuses visitors from some countries, and a UK VPN exit worked | yes |
| [StepStone](https://www.stepstone.de/jobs/frontend-developer?ag=age_7&orderByField=date) | Germany | the main German board, in German, mostly on-site or hybrid: 108 Frontend Developer postings over 7 days, and its "Nur Home-Office" filter matched none of them (2026-10-24); refuses visitors from some countries, and a VPN exit in the EU worked | yes |
| [get in IT](https://www.get-in-it.de/jobsuche?thematicPriority=5&homeOffice=1) | Germany | IT jobs only, theses and student jobs among them, in German; no keyword search, so the "Webentwicklung" field stands in for Frontend and Fullstack: 124 postings, 93 with the employer's "Home-Office" tick, which hybrid postings carry too (2026-10-24) | yes |
| [Devjobs.at](https://devjobs.at/) | Austria | small; most postings are in German; behind a bot check, so it is read through the browser | yes |
| [karriere.at](https://www.karriere.at/jobs/frontend?sort=date) | Austria | the largest Austrian board, in German and mostly hybrid: of 30 postings stating a work model 21 were Hybrid, 6 On-site and 3 Remote, none of those 3 a developer role (2026-10-24) | yes |
| [Swissdev Jobs](https://swissdevjobs.ch/) | Switzerland | high rates, mostly on-site | no |
| [jobs.ch](https://www.jobs.ch/en/vacancies/?term=frontend&sort-by=date) | Switzerland | the main Swiss board, no remote filter; none of 22 postings read on 2026-10-24 was fully remote | yes |
| [Free-Work](https://www.free-work.com/fr/tech-it/jobs?query=frontend&remote=full&sort=date) | France | IT freelance missions and CDI jobs together, in French; the fully remote filter left 1 frontend and 2 fullstack postings over a month on 2026-10-24, most postings being "Télétravail partiel" | yes |
| [Apec](https://www.apec.fr/candidat/recherche-emploi.html/emploi?motsCles=frontend&typesTeletravail=20767&sortsType=DATE) | France | the executives' (cadres) board, in French; 5 of 7 postings read came from recruiters; of 321 "frontend" offers over 30 days on 2026-10-24, 10 were "Télétravail total possible", 89 "partiel" and 15 "ponctuel"; DataDome blocks a plain fetch, so it is read through the browser | yes |
| [HelloWork](https://www.hellowork.com/fr-fr/emploi/recherche.html?k=frontend&t=Complet&st=date) | France | the largest private French board, every field, in French; of 173 "frontend" postings on 2026-10-24, 6 were "Télétravail complet" and 52 "partiel"; read over plain HTTPS | yes |
| [France Travail](https://candidat.francetravail.fr/offres/recherche?motsCles=front-end&tri=1) | France | the state agency's board, partner boards included; in French, no remote filter | yes |
| [Tecnoempleo](https://www.tecnoempleo.com/ofertas-trabajo/?te=frontend&en_remoto=,1,) | Spain | IT only, in Spanish; remote postings are open to applicants in Spain, 19 remote frontend postings on 2026-10-24 | yes |
| [InfoJobs](https://www.infojobs.net/jobsearch/search-results/list.xhtml?keyword=frontend&teleworkingIds=2&sinceDate=_7_DAYS&sortBy=PUBLICATION_DATE) | Spain | the largest Spanish board, in Spanish, with a "Solo teletrabajo" filter; 25 remote Frontend and 17 Fullstack postings over 7 days on 2026-10-24; a plain fetch gets a captcha page, so it is read through the browser | yes |
| [Net-Empregos](https://www.net-empregos.com/pesquisa-empregos.asp?chaves=frontend) | Portugal | every field, Portuguese and English; 103 "frontend" postings over 4 weeks on 2026-10-24, 2 of them under its "Teletrabalho" contract type, which held 17 programming postings in all | yes |
| [Jobat](https://www.jobat.be/en/jobs/results/frontend/ict?orderbyclause=-jobpublishdate&online=3d) | Belgium | every field, Dutch, French and English; keywords match loosely, so the ICT category narrows them: 25 Frontend and 7 Fullstack ICT postings over 3 days on 2026-10-24; no remote filter, and its "Remote work" benefit sat on hybrid postings only (8 of 8 read); behind Cloudflare, so it is read through the browser | yes |
| [Nationale Vacaturebank](https://www.nationalevacaturebank.nl/vacature/zoeken?query=frontend&sort=date) | Netherlands | every field, in Dutch; 131 postings matched "frontend" and 42 "fullstack" on 2026-10-24, and 256 of 275 records read came from the Jobdigger aggregator; its "Werkplek" filter is set on 46 of 1,301 postings (3 remote), so it is left off; read through its open search API, which skips the site's privacy gate | yes |
| [Jobindex](https://www.jobindex.dk/jobsoegning?q=frontend&jobage=3&sort=date) | Denmark | the largest Danish board and partly an aggregator, Danish and English: of 14 Frontend and 9 Fullstack cards over 3 days, 3 linked Jobindex's own copy and the rest the employer's page; its "100 % hjemmearbejde" filter held no Frontend or Fullstack posting (2026-10-24) | yes |
| [Platsbanken](https://arbetsformedlingen.se/platsbanken/) | Sweden | the state agency's board, read through its open JobTech API; in Swedish; its remote filter is a text guess that misses postings the employer marked remote, so none is set | yes |
| [Duunitori](https://duunitori.fi/tyopaikat?haku=frontend&order_by=date_posted) | Finland | the largest Finnish board, Finnish and English; 4 Frontend and 11 Fullstack postings on 2026-10-24, and its remote filter ("remote work mentioned") left none of them; the tagged postings are mostly hybrid | yes |
| [FINN](https://www.finn.no/job/search?q=frontend&home_office=2&sort=PUBLISHED_DESC) | Norway | the largest Norwegian board, mostly in Norwegian; its "Kun hjemmekontor" (home office only) filter held 0 Frontend and 1 Fullstack postings on 2026-10-24, and about half the postings leave the home-office field empty | yes |
| [hh.ru](https://hh.ru/search/vacancy?text=Frontend&schedule=remote) | Russia | a Russian board, every field, in Russian; the link keeps remote postings only | yes |
| [Relocate.me](https://relocate.me/) | EU-wide | roles that come with relocation | no |

## Tier 3 — startups and open-source companies

Small companies tend to decide fast and to hire on past work more than on location.

| Board | Notes | Read |
| --- | --- | --- |
| [Work at a Startup (YC)](https://www.workatastartup.com/) | has a "no US visa required" filter; needs a signed-in session | yes |
| [Hacker News: Who is Hiring](https://news.ycombinator.com/submitted?id=whoishiring) | a thread on the 1st of each month; search it for "remote" and "contractor"; PostingWatch reads the site's [jobs page](https://news.ycombinator.com/jobs) instead | no |
| [Wellfound](https://wellfound.com/jobs) | startups, mostly in the US; shows a captcha to visitors who are not signed in | yes |
| [Startup Jobs](https://startup.jobs/react-jobs?remote=true) | startups, with a remote filter | yes |
| [TechTree](https://jobs.techtree.dev/) | tech roles, with a remote filter | yes |

Some companies built around open source hire remotely and take applications on their own careers page: [Vercel](https://vercel.com/careers), [Netlify](https://netlify.com/careers), [Sentry](https://sentry.io/careers/), [Supabase](https://supabase.com/careers), [Cal.com](https://cal.com/careers), [PostHog](https://posthog.com/careers), [Clerk](https://clerk.com/careers), [Liveblocks](https://liveblocks.io/careers), [Payload](https://payloadcms.com/careers).

## Tier 4 — talent marketplaces

A marketplace vets the applicant once, then matches them with clients and handles compliance and payment. It is slower than applying to a posting, and the pay is often lower.

| Platform | Notes | Read |
| --- | --- | --- |
| [Proxify](https://proxify.io/) | EU clients, accepts applicants from Eastern Europe; long vetting | no |
| [Lemon.io](https://lemon.io/) | focuses on Eastern Europe | no |
| [Toptal](https://www.toptal.com/) | the hardest screening and the best rates of this group | no |
| [Gun.io](https://gun.io/) | US clients, built around contractors | no |
| [Arc.dev](https://arc.dev/) | also a job board; needs a signed-in session | yes |
| [Upstaff](https://upstaff.com/), [Gaper](https://gaper.io/) | smaller, easier screening | no |

---

## Boards to put last

- **Indeed (US)**: a "remote" job here is remote within the US. A `1099 contractor` search finds roles for US persons, since a 1099-NEC is a form for paying them; `"W-8BEN"` and `"international contractor"` find roles that pay contractors abroad. Read by PostingWatch.
- **Dice, Built In, levels.fyi**: US roles, with strict work-authorization filters. Read by PostingWatch.
- **Monster (US)**: US roles, like Dice. Its firewall refused every address tried, so its lines in the default job sites are commented out.
- **Job Bank (Canada)**: the government board. Employers' own postings ask for Canadian work authorization ("Do not apply if you are not authorized to work in Canada"), and its remote and hybrid filters held about 15 web and software developer postings on 2026-10-24. Read by PostingWatch.
- **Jobillico (Canada)**: Quebec employers hiring in Canada, many postings in French. Its telecommuting filter is the employer's own tick and covers hybrid roles, so a remote role there still means remote within Canada. Read by PostingWatch.
- **SEEK (New Zealand, Australia)**: the main board in both countries. A remote posting still asks for local work rights ("A valid NZ work visa is a pre-requisite"), and the NZ remote filter held 2 frontend and 3 full-stack postings over 3 days on 2026-10-24. The Australian host's Cloudflare check never cleared in testing. Read by PostingWatch.
- **Trade Me Jobs (New Zealand)**: the other main NZ board. Its IT search has no remote filter and held 7 frontend and 8 full-stack postings on 2026-10-24, and the one remote frontend role was open to applicants in Australia or New Zealand. It answers visitors from some countries with an empty 406 page; a New Zealand VPN exit worked. Read by PostingWatch.
- **LinkedIn**: the highest volume of postings. Use it to find a company, then apply on the company's own site. Read by PostingWatch.

## Search phrases

These phrases find roles open to applicants abroad, on any board with a text search:

```
"work from anywhere"      "worldwide"          "any timezone"
"international contractor" "B2B contract"      "contractor of record"
"W-8BEN"                  "Deel"               "Employer of Record"
"CET" OR "CEST" remote    "Europe remote"      "EMEA remote"
```

These phrases mark a role that is closed to them:

```
"US only"   "must reside"   "authorized to work in"   "GC/USC"
"W-2"       "1099"          "onsite"                  "hybrid"
```
