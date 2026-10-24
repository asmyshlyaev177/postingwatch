/** The boards a fresh install walks: seeded into settings.jsonc as JOB_SITES, and the file
 *  decides from then on. Kept as the dashboard shows them, notes and switched-off sites too. */
export const DEFAULT_JOB_SITES = `// Employer ATS boards read straight from vendor JSON — no browser, no search
// engine. Boards are discovered from the ATS job URLs every other site yields
// (data/ats-boards.json), and each run polls the least-recently-read slice.
// Not a real URL: src/handlers/ats.ts answers without navigating.
https://ats.local/boards

// Google sweep: one search per ATS vendor and careers-page path for every search
// keyword (site:lever.co "Frontend" after:<today−MAX_AGE_DAYS>, …), a title-match
// pass then a body-match pass. The query below is a placeholder the handler
// replaces, and this one line runs the whole sweep, on a separate throwaway-profile
// browser so the user's Google login is never used.
https://www.google.com/search?q=postingwatch-ats

https://my.greenhouse.io/jobs?query=react&date_posted=past_five_days&work_type[]=remote
https://wellfound.com/jobs
https://www.workingnomads.com/jobs?tag=react&sort=date
https://remoteok.com/remote-react-jobs
https://www.realworkfromanywhere.com/remote-frontend-jobs
https://javascript.jobs/remote
// https://relocate.me/international-jobs?query=React&country=&region%5B%5D=Europe&country%5B%5D=Netherlands&city%5B%5D=Amsterdam&city%5B%5D=The+Hague&city%5B%5D=Best&country%5B%5D=Germany&city%5B%5D=Hamburg&city%5B%5D=Berlin&country%5B%5D=United+Kingdom&city%5B%5D=London&country%5B%5D=Bulgaria&city%5B%5D=Sofia&country%5B%5D=Cyprus&city%5B%5D=Limassol&country%5B%5D=Portugal&city%5B%5D=Lisbon&country%5B%5D=Spain&city%5B%5D=Barcelona&city%5B%5D=San+Sebastian&type%5B%5D=remote
https://jobs.workable.com/search?query=React&workplace=remote&day_range=7
// https://4dayweek.io/react-jobs
https://www.ycombinator.com/jobs
https://startup.jobs/react-jobs?remote=true&since=7d
https://reactjobs.io/?isRemote=true
https://news.ycombinator.com/jobs
https://arc.dev/dashboard/d/global-remote-jobs/browse
https://builtin.com/jobs/remote/engineering/software-engineering?search=Frontend&daysSinceUpdated=7&skills=React&allLocations=true
https://remotefirstjobs.com/jobs/frontend?category=software_development&order_by=most_recent&posted_within=7d&remote=1
https://www.remotefrontendjobs.com/
// Not the front-end category: WWR still links it but has not populated it
// since at least 2026-08-24 (0 jobs in the HTML and its RSS). Front-end roles
// land here instead.
https://weworkremotely.com/categories/remote-full-stack-programming-jobs
https://findwork.dev/?search=category%3Afrontend&date_range__gte=7&sort_by=date&page=1
https://whoishiring.io/search/-1.2999/-32.6511/2.0000?order=time&search=frontend&time=now-7d

// Indeed, roles open to contractors outside the US.
//
// There is no "1099 contractor" search: a 1099-NEC is issued only to a US
// person, so the roles it finds are closed to everyone abroad. These searches
// find postings that name the paperwork used to pay a *foreign* contractor, or
// that say they hire outside the US. Few postings spell out the tax form, so
// they find less.
https://www.indeed.com/jobs?q=%22W-8BEN%22&l=Remote&fromage=7&sort=date
https://www.indeed.com/jobs?q=%22international+contractor%22+developer&l=Remote&fromage=7&sort=date
https://www.indeed.com/jobs?q=%22hire+anywhere%22+OR+%22work+from+anywhere%22+react&l=Remote&fromage=7&sort=date
// Employer-of-record / merchant-of-record names in a posting are a strong
// signal the company already pays contractors abroad and has the rails set up.
https://www.indeed.com/jobs?q=%28Deel+OR+%22Employer+of+Record%22+OR+Remote.com%29+react&l=Remote&fromage=7&sort=date

// Monster — the handler was built from saved pages because its WAF refused every exit tried here
// (2026-10-24), so these search URLs and filters are unverified; uncomment after one real run.
// https://www.monster.com/jobs/search?q=Frontend&where=Remote
// https://www.monster.com/jobs/search?q=Fullstack&where=Remote

https://www.linkedin.com/jobs/search?keywords=React&location=Remote&geoId=92000001&f_TPR=r86400&f_WT=2&position=1&pageNum=0

// Welcome to the Jungle — status-only: notifies when the
// "All your matches" count changes (no per-job parsing).
https://app.welcometothejungle.com/

// https://www.dice.com/jobs?filters.employmentType=FULLTIME%7CPARTTIME%7CCONTRACTS&filters.postedDate=THREE&filters.workplaceTypes=Remote&q=reactjs

// EU Remote Jobs — filters are applied via the handler (the first search keyword, language="English").
https://euremotejobs.com/

https://jobs.techtree.dev/?q=react&salaryMin=0&salaryOnly=false&workMode=%5B%22remote%22%5D&location=%5B%5D&experience=%5B%5D&contract=%5B%5D&tech=%5B%5D&stage=%5B%5D&equity=false&sort=newest

https://www.levels.fyi/jobs?locationSlug=georgia&postedAfterTimeType=days&postedAfterValue=2&searchText=Frontend&sortBy=date_published&workArrangements=remote

https://jaabz.com/jobs/programming/remote?keyword=frontend&experience_level=Mid-Senior+level&posted=3&search_submitted=1

// YC Work at a Startup — logged-in SPA; filters URL-encoded (remote only,
// eng FE/FS, no US visa required). Handler scrolls to load all jobs.
https://www.workatastartup.com/companies?demographic=any&hasEquity=any&hasSalary=any&industry=any&interviewProcess=any&jobType=any&layout=list-compact&remote=only&role=eng&role_type=fe&role_type=fs&sortBy=created_desc&tab=any&usVisaNotRequired=true

// Forcepull — server-rendered board. Detail pages carry a JSON-LD JobPosting.
// Handler drops region-restricted remote roles ("US only", "Canada only")
// unless allowed; Worldwide / Americas / European-timezone roles pass.
https://forcepull.com/jobs

// DEVjobs.at — Austrian board behind Vercel's bot checkpoint, so both list and
// detail pages go through the browser. Postings are mostly German even with
// englishOnly=on (that filter is about the workplace language, not the ad).
https://devjobs.at/jobs/search?text=react&workingModels=full-remote&englishOnly=on&sort=relevance

// ZipRecruiter Ireland — behind Cloudflare, so list and detail pages go through the
// browser. Newest first: without sort=published_at it lists by Best Match, and a run
// reads only the first page of 20.
https://www.ziprecruiter.ie/jobs/search?q=Frontend&l=New+Ross%2C+County+Wexford%2C+Ireland&lat=52.4&long=-6.94&d=&sort=published_at

// The four below all server-render the full posting + a JSON-LD JobPosting,
// so their handlers fetch detail pages over plain HTTPS (an http detail source).
https://www.arbeitnow.com/jobs/locations/remote?search=react&tags=&sort_by=newest&page=1
https://landing.jobs/jobs?page=1&gr=true&match=all&hd=false&t_co=false&t_st=false
https://nofluffjobs.com/remote/frontend?criteria=more%3Dno-travel%20%20jobLanguage%3Den&sort=newest
// HelloWork — France, the largest private board, every field, read over plain HTTPS. t=Complet is "Télétravail complet" (Partiel, Occasionnel, Pas_teletravail are the others), st=date newest first; a run reads the first page of 30. d=h|d|w|m is 24 hours, 3 days, a week or a month, but the fully remote searches held 6 Frontend and 10 Fullstack postings in all, 2 Fullstack over a week (2026-10-24), so the age is MAX_AGE_DAYS alone. The search matches the spelling ("full stack" 10, "fullstack" 7). Postings are in French.
https://www.hellowork.com/fr-fr/emploi/recherche.html?k=frontend&t=Complet&st=date
https://www.hellowork.com/fr-fr/emploi/recherche.html?k=full+stack&t=Complet&st=date
// Nationale Vacaturebank — the Netherlands (DPG Media), every field. The list comes from the board's open search API and its records are the postings, so no browser and no privacy gate. query is the keyword and sort=date newest first. The words of a query are ORed ("frontend developer" found 1,301 postings, "frontend" 131, "fullstack" 42, 2026-10-24), so each line is one word. No remote filter: the "Werkplek" facet (filters[workingPlace][]=Werken op afstand|Hybride|Werken op locatie) is set on 46 of 1,301 postings. No date filter in the URL or the UI, so the age window is MAX_AGE_DAYS alone. Postings are in Dutch, a few in English.
https://www.nationalevacaturebank.nl/vacature/zoeken?query=frontend&sort=date
https://www.nationalevacaturebank.nl/vacature/zoeken?query=fullstack&sort=date
// Jobat — Belgium, every field, read through the browser (Cloudflare challenges a plain fetch of the search and of a posting). /ict is the board's ICT category, since keywords match loosely: "frontend" alone found 1,710 postings, front-office jobs among them, against 395 in ICT. orderbyclause=-jobpublishdate is newest first (sort=date is ignored), online=3d the last 3 days (0d, 3d, 7d, 14d, 30d, 60d); 25 Frontend and 7 Fullstack ICT postings over 3 days (2026-10-24). No remote filter: the "Remote work" benefit marks home working on hybrid postings. Postings are in Dutch, French or English.
https://www.jobat.be/en/jobs/results/frontend/ict?orderbyclause=-jobpublishdate&online=3d
https://www.jobat.be/en/jobs/results/fullstack/ict?orderbyclause=-jobpublishdate&online=3d
// Net-Empregos — Portugal, read over plain HTTPS (JSON-LD postings). The search is newest first with no sort or date parameter, and one page holds 18 cards (the "frontend" page spanned 2 days, 2026-10-24). No remote filter: tipo=4 is the "Teletrabalho" contract type, exclusive with "Tempo Inteiro", and kept 2 of 103 frontend postings. "fullstack" and "full stack" match different postings (72 and 80), so both run. Postings are in Portuguese or English, a few in Spanish or French.
https://www.net-empregos.com/pesquisa-empregos.asp?chaves=frontend
https://www.net-empregos.com/pesquisa-empregos.asp?chaves=fullstack
https://www.net-empregos.com/pesquisa-empregos.asp?chaves=full%20stack
// StartupJobs.cz — Czechia, a startup board for every field. The browser draws the list from the board's search API, postings are read over plain HTTPS (JSON-LD). klicove-slovo is the keyword; pracovni-rezim=remote keeps postings offering remote beside hybrid or on-site. The URL takes no sort and no date filter, so the list is by relevance and the age window is MAX_AGE_DAYS alone. Keywords match loosely: "full-stack" found 42 remote postings, sales roles among them, "fullstack" 1, "frontend" 4 (2026-10-24). Postings are in Czech or English.
https://www.startupjobs.cz/nabidky?klicove-slovo=frontend&pracovni-rezim=remote
https://www.startupjobs.cz/nabidky?klicove-slovo=full-stack&pracovni-rezim=remote
// Jobindex — Denmark, partly an aggregator: a card links Jobindex's own copy (read over plain HTTPS) or the employer's page (read by that host's handler). jobage is the age in days (any number), sort=date newest first. No remote filter: the "100 % hjemmearbejde" facet (employment_place=2) held no Frontend or Fullstack posting in the whole live index, and "Muligt" (=3) marks hybrid ones (2026-10-24). Postings are in Danish or English.
https://www.jobindex.dk/jobsoegning?q=frontend&jobage=3&sort=date
https://www.jobindex.dk/jobsoegning?q=fullstack&jobage=3&sort=date
// theprotocol.it — Poland, Pracuj Group's IT board, read through the browser (a plain fetch gets Cloudflare's challenge). zdalna;rw is the remote work mode, which also keeps postings offering remote beside hybrid or on-site; kw is the keyword and sort=date newest first. No date filter in the URL or the UI, so the age window is MAX_AGE_DAYS alone; a page holds 50 cards (37 Frontend and 75 Fullstack remote postings, 2026-10-24). Postings are in Polish or English.
https://theprotocol.it/filtry/zdalna;rw?kw=frontend&sort=date
https://theprotocol.it/filtry/zdalna;rw?kw=fullstack&sort=date
// Apec — France, the executives' (cadres) board, read through the browser (DataDome walls a plain fetch). typesTeletravail=20767 is "Télétravail total possible" (20765 partiel, 20766 ponctuel), sortsType=DATE newest first; a run reads the first 20 cards. anciennetePublication=101850|101851|101852 is 24 hours, 7 or 30 days, but offers stay listed 30 days anyway and a 7-day window held 3 remote "frontend" offers (2026-10-24), so the age is MAX_AGE_DAYS alone. The search matches the spelling: "full stack" found 7 remote offers against "fullstack" 3, "frontend" 10 against "front-end" 1. Postings are in French.
https://www.apec.fr/candidat/recherche-emploi.html/emploi?motsCles=frontend&typesTeletravail=20767&sortsType=DATE
https://www.apec.fr/candidat/recherche-emploi.html/emploi?motsCles=full%20stack&typesTeletravail=20767&sortsType=DATE
// get in IT — Germany, an IT-only board; the list comes from its search API and postings over plain HTTPS (JSON-LD). The board has no keyword search, so one line covers Frontend and Fullstack: thematicPriority=5 is the "Webentwicklung" (web development) field, 124 postings; homeOffice=1 is the employer's "Home-Office" tick, 93 of them, which hybrid postings carry too (2026-10-24). No sort and no date filter. Postings are in German.
https://www.get-in-it.de/jobsuche?thematicPriority=5&homeOffice=1
// Jobs.cz — Czechia, read through the browser (a third of postings redirect to the employer's career site, which draws them by script). arrangement=work-mostly-from-home is the employer's "Práce převážně z domova" tick, which hybrid postings carry too; date=3d is the last 3 days (24h, 3d, 7d). The search has no sort and lists by relevance, and it matches as spelled ("full stack" 11 remote postings, "fullstack" 1, 2026-10-24). Postings are mostly in Czech.
https://www.jobs.cz/prace/?q%5B%5D=frontend&arrangement=work-mostly-from-home&date=3d
https://www.jobs.cz/prace/?q%5B%5D=full%20stack&arrangement=work-mostly-from-home&date=3d
// InfoJobs — Spain, read through the browser (a plain fetch gets Imperva's captcha page). teleworkingIds=2 is "Solo teletrabajo", sinceDate=_7_DAYS the last 7 days (the menu has 24 hours, 7 and 15 days, no 3), sortBy=PUBLICATION_DATE newest first; a run reads the first page of 20 (25 Frontend and 17 Fullstack postings over 7 days, 2026-10-24). Postings are in Spanish.
https://www.infojobs.net/jobsearch/search-results/list.xhtml?keyword=frontend&teleworkingIds=2&sinceDate=_7_DAYS&sortBy=PUBLICATION_DATE
https://www.infojobs.net/jobsearch/search-results/list.xhtml?keyword=fullstack&teleworkingIds=2&sinceDate=_7_DAYS&sortBy=PUBLICATION_DATE
// FINN — Norway, read over plain HTTPS (JSON-LD postings). home_office=2 is "Kun hjemmekontor", remote only (1 is partly from home, 3 not at all; about half the postings leave the field empty and drop out), and sort=PUBLISHED_DESC is newest first. No date filter: the only one is published=1, today's postings, and a remote search lists far under one 50-card page (0 Frontend and 1 Fullstack, 2026-10-24). Postings are mostly in Norwegian.
https://www.finn.no/job/search?q=frontend&home_office=2&sort=PUBLISHED_DESC
https://www.finn.no/job/search?q=fullstack&home_office=2&sort=PUBLISHED_DESC
// Pracuj.pl — Poland, read through the browser (a plain fetch gets Cloudflare's challenge). praca%20zdalna;wm,home-office is the remote work mode, which also keeps postings offering remote beside hybrid or on-site; p=3 is the last 3 days by last publication (the board redirects it to an ostatnich%203%20dni;p,3 segment), and sc=0 is newest first. Postings are in Polish or English.
https://www.pracuj.pl/praca/frontend;kw/praca%20zdalna;wm,home-office?sc=0&p=3
https://www.pracuj.pl/praca/fullstack;kw/praca%20zdalna;wm,home-office?sc=0&p=3
// CV-Library — UK, read over plain HTTPS (JSON-LD postings), geo-walled outside the UK. posted=3 is the last 3 days, order=-posted newest first and limit=100 the largest page, which held the whole window (20 Frontend and 22 Full Stack postings, 2026-10-24). No remote filter: the "Remote only" distance never reaches the search, remote=1 and remote=true empty it, and the remote tick it would read sat on hybrid postings.
https://www.cv-library.co.uk/frontend-developer-jobs?posted=3&order=-posted&limit=100
https://www.cv-library.co.uk/full-stack-developer-jobs?posted=3&order=-posted&limit=100
// karriere.at — Austria, read over plain HTTPS (JSON-LD postings). sort=date is newest first after the sponsored cards; the board has no date filter. No homeoffice=true: it keeps Hybrid postings only, dropping the ones whose work model is Remote (0 of 3 in a remote search, 2026-10-24). "full-stack" matches "Full Stack" titles too (99 postings against 35 for "fullstack"). Postings are mostly in German.
https://www.karriere.at/jobs/frontend?sort=date
https://www.karriere.at/jobs/full-stack?sort=date
// Duunitori — Finland, read through the browser (a plain fetch gets a 403 Cloudflare challenge). order_by=date_posted is newest first; the URL takes no date filter. No remote filter: filter_remote_work=remote_work keeps postings that mention remote work, mostly hybrid ones, and emptied both searches on 2026-10-24 (4 frontend and 11 fullstack postings without it). Postings are in Finnish or English.
https://duunitori.fi/tyopaikat?haku=frontend&order_by=date_posted
https://duunitori.fi/tyopaikat?haku=fullstack&order_by=date_posted
// Totaljobs — UK; IrishJobs — Ireland. One StepStone app, read over plain HTTPS (JSON-LD postings), both geo-walled outside their country. On totaljobs wfh=1 is "Work From Home" and postedWithin=3 the last 3 days, newest first by default; only the "<keyword>-developer" slugs honour them, since /jobs/frontend and /jobs/full-stack-developer serve another search that ignores both (2026-10-24). IrishJobs has no wfh facet, so its lines use the "Work From Home" job type path, and sort=2 is newest first.
https://www.totaljobs.com/jobs/frontend-developer?postedWithin=3&wfh=1
https://www.totaljobs.com/jobs/fullstack-developer?postedWithin=3&wfh=1
https://www.irishjobs.ie/jobs/work-from-home/frontend?postedWithin=3&sort=2
https://www.irishjobs.ie/jobs/work-from-home/fullstack?postedWithin=3&sort=2
// StepStone — Germany, read through the browser; postings are mostly in German. ag=age_7 is the board's "Neuer als 7 Tage" (the menu also has age_1; age_3 is off the menu and let 18-day-old postings through) and orderByField=date its newest-first sort, which ordered a Software Developer list by date but not a Full Stack one (2026-10-24); a run reads the first page of 25. No remote filter: wfh=1 ("Nur Home-Office") held no exact Frontend Developer match over 7 days and was ignored on a Software Developer search (266 with and without it), so the work-type gate decides.
https://www.stepstone.de/jobs/frontend-developer?ag=age_7&orderByField=date
https://www.stepstone.de/jobs/full-stack-developer?ag=age_7&orderByField=date
// stepstone.at and stepstone.be share the platform but were not checked from here (stepstone.be answered "Access denied" through the VPN exit that reached stepstone.de, stepstone.at was not tried); the lines assume the German shape.
// https://www.stepstone.at/jobs/frontend-developer?ag=age_7&orderByField=date
// https://www.stepstone.at/jobs/full-stack-developer?ag=age_7&orderByField=date
// https://www.stepstone.be/jobs/frontend-developer?ag=age_7&orderByField=date
// https://www.stepstone.be/jobs/full-stack-developer?ag=age_7&orderByField=date
// Trade Me Jobs — New Zealand, the IT category. sort_order=JobsLatestListingDesc is "Latest jobs"; the search has no remote or date filter in its URL (/a/jobs/work-from-home/<category> is a landing page that takes no keyword and held 2 IT postings, 2026-10-24), so the work-type and age gates decide. A search with no result redirects to the jobs home: "fullstack" found none, "full stack" 8.
https://www.trademe.co.nz/a/jobs/it/search?search_string=frontend&sort_order=JobsLatestListingDesc
https://www.trademe.co.nz/a/jobs/it/search?search_string=full%20stack&sort_order=JobsLatestListingDesc
// SEEK — New Zealand and Australia, one app on two hosts, read through the browser (a plain fetch gets a 403 challenge). /remote is the board's own remote filter, daterange=3 the last 3 days, sortmode=ListedDate newest first; NZ lists 2-3 remote postings a search over 3 days (2026-10-24). The AU host could not be checked from Georgia (Cloudflare geo wall, a US exit too); its lines follow the NZ ones' shape.
https://nz.seek.com/frontend-developer-jobs/remote?daterange=3&sortmode=ListedDate
https://nz.seek.com/full-stack-developer-jobs/remote?daterange=3&sortmode=ListedDate
https://au.seek.com/frontend-developer-jobs/remote?daterange=3&sortmode=ListedDate
https://au.seek.com/full-stack-developer-jobs/remote?daterange=3&sortmode=ListedDate
// Free-Work — France, IT freelance missions and CDI jobs. remote=full is "Télétravail 100%" and sort=date newest first; a run reads the first 16 cards. freshness=less_than_7_days exists but emptied both searches on 2026-10-24 (1 frontend and 2 fullstack fully remote postings over a month), and an empty list two runs running flags the site, so the age is MAX_AGE_DAYS alone. Postings are in French.
https://www.free-work.com/fr/tech-it/jobs?query=frontend&remote=full&sort=date
https://www.free-work.com/fr/tech-it/jobs?query=fullstack&remote=full&sort=date
// Platsbanken — Sweden, read through the JobTech search API; postings are mostly in Swedish. published-after counts minutes (4320 = 3 days), newest first. No remote=true: it is a phrase match that skipped all 3 frontend postings the employer marked remote and passed on-site ones (2026-10-24), so the work-type gate decides.
https://jobsearch.api.jobtechdev.se/search?q=Frontend&published-after=4320&sort=pubdate-desc&limit=100
https://jobsearch.api.jobtechdev.se/search?q=Fullstack&published-after=4320&sort=pubdate-desc&limit=100
// Job Bank — Canada, the government board; postings ask for Canadian work authorization. Keyword search matches occupation titles and finds next to nothing, so the lines are two occupations (NOC 21234 web developers, 21232 software developers) under the board's remote and hybrid filters (fskl), newest first. No date filter: fage takes any number of days, but the two lists hold 5 and 10 postings in all (2026-10-24), so a 3-day window would read empty most runs.
https://www.jobbank.gc.ca/jobsearch/jobsearch?fn21=21234&fskl=15141&fskl=100000&sort=D
https://www.jobbank.gc.ca/jobsearch/jobsearch?fn21=21232&fskl=15141&fskl=100000&sort=D
// Tecnoempleo — Spain, IT board. en_remoto=,1, is "100% En remoto"; no sort parameter (a few featured cards, then newest first) and no date filter but "Hoy", so a run reads the first page of 30. Postings are in Spanish.
https://www.tecnoempleo.com/ofertas-trabajo/?te=frontend&en_remoto=,1,
https://www.tecnoempleo.com/ofertas-trabajo/?te=fullstack&en_remoto=,1,
// France Travail — France, the state employment agency. tri=1 is newest first, emission=3 the last 3 days; no télétravail filter exists, and a run reads the first 20 cards. Postings are in French. The search matches the spelling: "front-end" found 38 over 3 days against "frontend" 5, "full stack" 188 against "fullstack" 94 (2026-10-24).
https://candidat.francetravail.fr/offres/recherche?motsCles=front-end&offresPartenaires=true&tri=1&emission=3
https://candidat.francetravail.fr/offres/recherche?motsCles=full+stack&offresPartenaires=true&tri=1&emission=3
// jobs.ch — Switzerland. sort-by=date is newest first (sort=date is ignored) and publication-date takes any number of days; a run reads the first page of 20. No remote filter: benefit=working-from-home matches the employer profile's benefit, not the posting's arrangement.
https://www.jobs.ch/en/vacancies/?term=frontend&sort-by=date&publication-date=3
https://www.jobs.ch/en/vacancies/?term=fullstack&sort-by=date&publication-date=3
// justjoin.it — Poland, IT board, JavaScript category, remote. sortBy=published is newest first; the publication-date menu has no URL parameter, so the age window is MAX_AGE_DAYS alone.
https://justjoin.it/job-offers/remote/javascript?keyword=frontend&sortBy=published
https://justjoin.it/job-offers/remote/javascript?keyword=fullstack&sortBy=published
// reed.co.uk — UK. No sort in the URL: the search serves no sort control and lists by relevance, and 3 days of remote results fit its first page of 25. Reed matches the spelling, so "full stack" (25) not "fullstack" (2).
https://www.reed.co.uk/jobs/front-end-jobs?dateCreatedOffSet=lastthreedays&workingOption=remote
https://www.reed.co.uk/jobs/full-stack-jobs?dateCreatedOffSet=lastthreedays&workingOption=remote
// Jobillico — Canada (Quebec). imc1=1048576 is the employer's telecommuting tick, hybrid included; no date filter in the URL.
https://www.jobillico.com/search-jobs?skwd=frontend&imc1=1048576&sort=date
https://www.jobillico.com/search-jobs?skwd=full+stack&imc1=1048576&sort=date
// hh.ru — postings are in Russian, so they pass the language gate only with Russian allowed.
https://hh.ru/search/vacancy?text=Frontend&schedule=remote&order_by=publication_time&search_period=3
https://hh.ru/search/vacancy?text=Fullstack&schedule=remote&order_by=publication_time&search_period=3
// NoDesk — the bare /remote-jobs/ board is every category (sales, support,
// hospitality…); /remote-jobs/react/ narrows it to React roles if the
// relevance gate ends up burning too many calls here.

// // WORKDAY
// https://capitalone.wd12.myworkdayjobs.com/Capital_One
// https://workday.wd5.myworkdayjobs.com/Workday
// https://hpe.wd5.myworkdayjobs.com/Jobsathpe
// https://mufgub.wd3.myworkdayjobs.com/MUFG-Careers
// https://generalmotors.wd5.myworkdayjobs.com/Careers_GM
// https://vanguard.wd5.myworkdayjobs.com/vanguard_external
// https://nike.wd1.myworkdayjobs.com/nke
// https://ag.wd3.myworkdayjobs.com/Airbus
// https://cat.wd5.myworkdayjobs.com/CaterpillarCareers
// https://kbr.wd5.myworkdayjobs.com/KBR_Careers
// https://gevernova.wd5.myworkdayjobs.com/Vernova_ExternalSite
// https://cox.wd1.myworkdayjobs.com/Cox_External_Career_Site_1
// https://gehc.wd5.myworkdayjobs.com/GEHC_ExternalSite
// https://stord.wd503.myworkdayjobs.com/Stord_External_Career
// https://slihrms.wd3.myworkdayjobs.com/Careers
// https://harriscomputer.wd3.myworkdayjobs.com/1
// https://thinkbrg.wd5.myworkdayjobs.com/brg_external_career_site
// https://ameriprise.wd5.myworkdayjobs.com/Ameriprise
// https://elanco.wd5.myworkdayjobs.com/External_Career
// https://bpinternational.wd3.myworkdayjobs.com/bpCareers
// https://tbc.wd12.myworkdayjobs.com/LyricCareers
// https://toyota.wd503.myworkdayjobs.com/TMNA
// https://alcon.wd5.myworkdayjobs.com/careers_alcon
// https://pfizer.wd1.myworkdayjobs.com/PfizerCareers
// https://lonza.wd3.myworkdayjobs.com/Lonza_Careers

https://nodesk.co/remote-jobs/`;
