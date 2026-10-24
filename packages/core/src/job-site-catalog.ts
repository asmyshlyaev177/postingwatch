// No imports: the dashboard bundles this file to list the boards a search can walk.

/** Who a board lists for, narrowest last: a search of one scope also fits every wider one. */
export const SITE_SCOPES = ['any', 'software', 'web-frontend'] as const;
export type SiteScope = (typeof SITE_SCOPES)[number];

/** The age window an install starts with, and what a board's day filter is set to without one. */
export const DEFAULT_MAX_AGE_DAYS = 3;

/** One entry of a board's date menu: the window it means, and what its URL calls it. */
export interface DayStep {
  days: number;
  value: string;
}

export interface CatalogSite {
  host: string;
  /** `{{keyword}}` is a search keyword URL-encoded, `{{slug}}` lowercased and hyphenated; a board
   *  with either is listed once per keyword. `{{days}}` is the age window where the board takes one. */
  url: string;
  scope: SiteScope;
  /** The windows the board's date filter offers, ascending; the age window is rounded up to one.
   *  Absent, the filter takes any whole number of days. */
  days?: readonly DayStep[];
  /** Written above the address as // lines, so the job sites keep the board's note. */
  note?: string;
  /** Ticked when the wizard lists it: the boards that pass most postings. */
  ticked?: boolean;
  /** A word `{{slug}}` must end in, added unless the keyword already ends in it. */
  slugSuffix?: string;
}

/** A menu whose URL values are the day counts themselves. */
const dayMenu = (...days: number[]): DayStep[] => days.map((d) => ({ days: d, value: String(d) }));

/** Every board a handler reads, as a search of any field would walk it, best yield first:
 *  the order is by postings passed over 14 days (query and figures in CLAUDE.md). */
export const JOB_SITE_CATALOG: readonly CatalogSite[] = [
  {
    host: 'www.linkedin.com',
    url: 'https://www.linkedin.com/jobs/search?keywords={{keyword}}&location=Remote&geoId=92000001&f_TPR=r86400&f_WT=2&position=1&pageNum=0',
    scope: 'any',
    ticked: true,
    note: 'Needs a signed-in LinkedIn session in the scraping browser.',
  },
  {
    host: 'www.google.com',
    // No placeholder, so it is listed once: the handler sweeps every keyword per line, and a
    // second line ran the same sweep again in parallel (2026-10-23).
    url: 'https://www.google.com/search?q=postingwatch-ats',
    scope: 'any',
    ticked: true,
    note: 'One sweep over the ATS vendors and careers-page paths for every search keyword, title match then body match, on a throwaway Google profile. The query here is a placeholder the handler replaces; one line runs the whole sweep.',
  },
  {
    host: 'ats.local',
    url: 'https://ats.local/boards',
    scope: 'any',
    ticked: true,
    note: "Employers' own ATS boards (Greenhouse, Lever, Ashby…), read as vendor JSON. Not a real URL: the ats handler answers without navigating.",
  },
  {
    host: 'www.indeed.com',
    url: 'https://www.indeed.com/jobs?q={{keyword}}&l=Remote&fromage={{days}}&sort=date',
    scope: 'any',
    ticked: true,
    days: dayMenu(1, 3, 7, 14, 30),
  },
  {
    host: 'app.welcometothejungle.com',
    url: 'https://app.welcometothejungle.com/',
    scope: 'any',
    note: 'Status-only: notifies when the "All your matches" count changes. Needs a signed-in session.',
  },
  {
    host: 'www.workingnomads.com',
    url: 'https://www.workingnomads.com/jobs?tag={{slug}}&sort=date',
    scope: 'any',
  },
  {
    host: 'www.remotefrontendjobs.com',
    url: 'https://www.remotefrontendjobs.com/',
    scope: 'web-frontend',
  },
  {
    host: 'builtin.com',
    // Uncategorised: the software-engineering category hid analyst and security titles (2026-10-09).
    url: 'https://builtin.com/jobs/remote?search={{keyword}}&daysSinceUpdated={{days}}&allLocations=true',
    scope: 'software',
    days: dayMenu(1, 3, 7, 30),
  },
  { host: 'reactjobs.io', url: 'https://reactjobs.io/?isRemote=true', scope: 'web-frontend' },
  {
    host: 'arc.dev',
    url: 'https://arc.dev/dashboard/d/global-remote-jobs/browse',
    scope: 'software',
    note: 'Needs a signed-in arc.dev session in the scraping browser.',
  },
  { host: 'wellfound.com', url: 'https://wellfound.com/jobs', scope: 'any' },
  {
    host: 'findwork.dev',
    url: 'https://findwork.dev/?search=category%3Afrontend&date_range__gte={{days}}&sort_by=date&page=1',
    scope: 'web-frontend',
    days: dayMenu(7, 14, 30),
  },
  {
    host: 'www.levels.fyi',
    url: 'https://www.levels.fyi/jobs?postedAfterTimeType=days&postedAfterValue={{days}}&searchText={{keyword}}&sortBy=date_published&workArrangements=remote',
    scope: 'software',
  },
  {
    host: 'euremotejobs.com',
    url: 'https://euremotejobs.com/',
    scope: 'any',
    note: "The handler types the first search keyword into the board's own filter.",
  },
  {
    host: 'my.greenhouse.io',
    url: 'https://my.greenhouse.io/jobs?query={{keyword}}&date_posted=past_five_days&work_type[]=remote',
    scope: 'any',
  },
  {
    host: 'jobs.workable.com',
    url: 'https://jobs.workable.com/search?query={{keyword}}&workplace=remote&day_range={{days}}',
    scope: 'any',
  },
  {
    host: 'remotefirstjobs.com',
    url: 'https://remotefirstjobs.com/jobs/frontend?category=software_development&order_by=most_recent&posted_within={{days}}&remote=1',
    scope: 'web-frontend',
    days: [
      { days: 1, value: '24h' },
      { days: 3, value: '3d' },
      { days: 7, value: '7d' },
    ],
  },
  {
    host: 'startup.jobs',
    url: 'https://startup.jobs/{{slug}}-jobs?remote=true&since={{days}}',
    scope: 'any',
    days: [
      { days: 1, value: '1d' },
      { days: 7, value: '7d' },
      { days: 30, value: '30d' },
    ],
  },
  {
    host: 'jaabz.com',
    url: 'https://jaabz.com/jobs/programming/remote?keyword={{keyword}}&experience_level=Mid-Senior+level&posted={{days}}&search_submitted=1',
    scope: 'software',
    days: dayMenu(1, 3, 7, 14, 30),
  },
  {
    host: 'www.arbeitnow.com',
    url: 'https://www.arbeitnow.com/jobs/locations/remote?search={{keyword}}&tags=&sort_by=newest&page=1',
    scope: 'any',
  },
  { host: 'forcepull.com', url: 'https://forcepull.com/jobs', scope: 'any' },
  { host: 'nodesk.co', url: 'https://nodesk.co/remote-jobs/', scope: 'any' },
  {
    host: 'www.workatastartup.com',
    url: 'https://www.workatastartup.com/companies?demographic=any&hasEquity=any&hasSalary=any&industry=any&interviewProcess=any&jobType=any&layout=list-compact&remote=only&role=eng&role_type=fe&role_type=fs&sortBy=created_desc&tab=any&usVisaNotRequired=true',
    scope: 'web-frontend',
    note: 'YC Work at a Startup: remote front-end and full-stack engineering roles. Needs a signed-in session.',
  },
  { host: 'remoteok.com', url: 'https://remoteok.com/remote-{{slug}}-jobs', scope: 'any' },
  {
    host: 'jobs.techtree.dev',
    url: 'https://jobs.techtree.dev/?q={{keyword}}&salaryMin=0&salaryOnly=false&workMode=%5B%22remote%22%5D&location=%5B%5D&experience=%5B%5D&contract=%5B%5D&tech=%5B%5D&stage=%5B%5D&equity=false&sort=newest',
    scope: 'software',
  },
  {
    host: 'www.realworkfromanywhere.com',
    url: 'https://www.realworkfromanywhere.com/remote-frontend-jobs',
    scope: 'web-frontend',
  },
  { host: 'javascript.jobs', url: 'https://javascript.jobs/remote', scope: 'web-frontend' },
  {
    host: 'devjobs.at',
    url: 'https://devjobs.at/jobs/search?text={{keyword}}&workingModels=full-remote&englishOnly=on&sort=relevance',
    scope: 'software',
    note: 'Austrian board; most postings are in German even with the English filter on.',
  },
  {
    host: 'whoishiring.io',
    url: 'https://whoishiring.io/search/-1.2999/-32.6511/2.0000?order=time&search={{keyword}}&time=now-{{days}}',
    scope: 'software',
    days: [
      { days: 1, value: '1d' },
      { days: 7, value: '7d' },
      { days: 30, value: '30d' },
    ],
  },
  {
    host: 'weworkremotely.com',
    url: 'https://weworkremotely.com/categories/remote-full-stack-programming-jobs',
    scope: 'web-frontend',
    note: 'The full-stack category: WWR still links a front-end one but has not populated it since 2026-08.',
  },
  {
    host: 'nofluffjobs.com',
    url: 'https://nofluffjobs.com/remote/frontend?criteria=more%3Dno-travel%20%20jobLanguage%3Den&sort=newest',
    scope: 'web-frontend',
  },
  { host: 'news.ycombinator.com', url: 'https://news.ycombinator.com/jobs', scope: 'software' },
  { host: 'www.ycombinator.com', url: 'https://www.ycombinator.com/jobs', scope: 'any' },
  {
    host: 'landing.jobs',
    url: 'https://landing.jobs/jobs?page=1&gr=true&match=all&hd=false&t_co=false&t_st=false',
    scope: 'software',
  },
  // Newest first: without the sort the board lists by Best Match, and a run reads its first page.
  {
    host: 'www.ziprecruiter.ie',
    url: 'https://www.ziprecruiter.ie/jobs/search?q={{keyword}}&sort=published_at',
    scope: 'any',
  },
  {
    host: 'hh.ru',
    url: 'https://hh.ru/search/vacancy?text={{keyword}}&schedule=remote&order_by=publication_time&search_period={{days}}',
    scope: 'any',
    // The board's own date menu (за сутки, три дня, неделю, месяц).
    days: dayMenu(1, 3, 7, 30),
    note: 'Postings are in Russian, so they pass the language gate only with Russian in ALLOWED_LANGUAGES.',
  },
  {
    host: 'www.hellowork.com',
    // t=Complet is "Télétravail complet"; st=date is newest first.
    url: 'https://www.hellowork.com/fr-fr/emploi/recherche.html?k={{keyword}}&t=Complet&st=date&d={{days}}',
    scope: 'any',
    // The board's date menu (depuis 24h, 3 jours, 1 semaine, 1 mois) is lettered, not counted.
    days: [
      { days: 1, value: 'h' },
      { days: 3, value: 'd' },
      { days: 7, value: 'w' },
      { days: 30, value: 'm' },
    ],
    note: 'France, the largest private board, every field. Postings are in French, so they pass the language gate only with French in ALLOWED_LANGUAGES.',
  },
  {
    host: 'www.nationalevacaturebank.nl',
    // A query's words are ORed ("frontend developer" found 1,301 postings, "frontend" 131, 2026-10-24).
    // No remote filter: the "Werkplek" facet is set on 46 of 1,301 postings. No date filter.
    url: 'https://www.nationalevacaturebank.nl/vacature/zoeken?query={{keyword}}&sort=date',
    scope: 'any',
    note: 'The Netherlands, every field. Postings are in Dutch, a few in English; Dutch ones pass the language gate only with Dutch in ALLOWED_LANGUAGES.',
  },
  {
    host: 'www.jobat.be',
    // /ict is the board's ICT category: keywords match loosely, and "frontend" alone found 1,710
    // postings, front-office jobs among them, against 395 in ICT (2026-10-24). No remote filter.
    url: 'https://www.jobat.be/en/jobs/results/{{slug}}/ict?orderbyclause=-jobpublishdate&online={{days}}',
    scope: 'software',
    days: [
      { days: 1, value: '0d' },
      { days: 3, value: '3d' },
      { days: 7, value: '7d' },
      { days: 14, value: '14d' },
      { days: 30, value: '30d' },
      { days: 60, value: '60d' },
    ],
    note: 'Belgium, every field. Postings are in Dutch, French or English.',
  },
  {
    host: 'www.net-empregos.com',
    // Newest first by default, no date parameter. No tipo=4: "Teletrabalho" is a contract type
    // exclusive with "Tempo Inteiro", and kept 2 of 103 frontend postings (2026-10-24).
    url: 'https://www.net-empregos.com/pesquisa-empregos.asp?chaves={{keyword}}',
    scope: 'any',
    note: 'Portugal. No remote filter, so the work-type gate and the model decide. Postings are in Portuguese or English, a few in Spanish or French.',
  },
  {
    host: 'www.startupjobs.cz',
    // The remote work mode, which keeps postings offering remote beside other modes; no sort, no date filter.
    url: 'https://www.startupjobs.cz/nabidky?klicove-slovo={{keyword}}&pracovni-rezim=remote',
    scope: 'any',
    note: 'Czechia, startups in every field. Keywords match loosely. Postings are in Czech or English.',
  },
  {
    host: 'www.jobindex.dk',
    // No remote filter: the "100 % hjemmearbejde" facet (employment_place=2) held no Frontend or
    // Fullstack posting in the whole live index (2026-10-24). jobage takes any number of days.
    url: 'https://www.jobindex.dk/jobsoegning?q={{keyword}}&jobage={{days}}&sort=date',
    scope: 'any',
    note: "Denmark, partly an aggregator: a card links Jobindex's own copy or the employer's page, each read by its own handler. Postings are in Danish or English, so Danish ones pass the language gate only with Danish in ALLOWED_LANGUAGES.",
  },
  {
    host: 'theprotocol.it',
    // The remote work mode, newest first (sort=date); the board has no date filter.
    url: 'https://theprotocol.it/filtry/zdalna;rw?kw={{keyword}}&sort=date',
    scope: 'software',
    note: 'Poland, IT only. Read through the browser: a plain fetch gets a Cloudflare challenge. Postings are in Polish or English.',
  },
  {
    host: 'www.apec.fr',
    // typesTeletravail=20767 is "Télétravail total possible"; sortsType=DATE is newest first.
    url: 'https://www.apec.fr/candidat/recherche-emploi.html/emploi?motsCles={{keyword}}&typesTeletravail=20767&sortsType=DATE&anciennetePublication={{days}}',
    scope: 'any',
    // The board's date menu (dernières 24h, 7 et 30 derniers jours) is coded, not counted.
    days: [
      { days: 1, value: '101850' },
      { days: 7, value: '101851' },
      { days: 30, value: '101852' },
    ],
    note: "France, the executives' (cadres) board, read through the browser. Postings are in French, so they pass the language gate only with French in ALLOWED_LANGUAGES.",
  },
  {
    host: 'www.get-in-it.de',
    // No keyword search: thematicPriority=5 is the web-development field, homeOffice=1 the employer's
    // Home-Office tick, which hybrid postings carry too. No date filter and no sort.
    url: 'https://www.get-in-it.de/jobsuche?thematicPriority=5&homeOffice=1',
    scope: 'web-frontend',
    note: 'Postings are in German, so they pass the language gate only with German in ALLOWED_LANGUAGES.',
  },
  {
    host: 'www.jobs.cz',
    // The employer's "Práce převážně z domova" tick, which hybrid postings carry too. No sort:
    // the search lists by relevance.
    url: 'https://www.jobs.cz/prace/?q%5B%5D={{keyword}}&arrangement=work-mostly-from-home&date={{days}}',
    scope: 'any',
    days: [
      { days: 1, value: '24h' },
      { days: 3, value: '3d' },
      { days: 7, value: '7d' },
    ],
    note: 'Postings are mostly in Czech, so most pass the language gate only with Czech in ALLOWED_LANGUAGES.',
  },
  {
    host: 'www.infojobs.net',
    // teleworkingIds=2 is "Solo teletrabajo", sortBy=PUBLICATION_DATE newest first.
    url: 'https://www.infojobs.net/jobsearch/search-results/list.xhtml?keyword={{keyword}}&teleworkingIds=2&sinceDate={{days}}&sortBy=PUBLICATION_DATE',
    scope: 'any',
    // The board's own date menu (Últimas 24 horas, Últimos 7 días, Últimos 15 días).
    days: [
      { days: 1, value: '_24_HOURS' },
      { days: 7, value: '_7_DAYS' },
      { days: 15, value: '_15_DAYS' },
    ],
    note: 'Spain. Postings are in Spanish, so they pass the language gate only with Spanish in ALLOWED_LANGUAGES.',
  },
  {
    host: 'www.finn.no',
    // Remote only (home_office=2, "Kun hjemmekontor"), newest first. The one date filter is
    // published=1, today's postings, so the age window is not set.
    url: 'https://www.finn.no/job/search?q={{keyword}}&home_office=2&sort=PUBLISHED_DESC',
    scope: 'any',
    note: 'Postings are mostly in Norwegian, so most pass the language gate only with Norwegian in ALLOWED_LANGUAGES.',
  },
  {
    host: 'www.pracuj.pl',
    // The remote work mode, newest first (sc=0); p is the board's own date menu, which counts
    // from a posting's last publication.
    url: 'https://www.pracuj.pl/praca/{{keyword}};kw/praca%20zdalna;wm,home-office?sc=0&p={{days}}',
    scope: 'any',
    days: dayMenu(1, 3, 7, 14, 30),
    note: 'Poland. Read through the browser: a plain fetch gets a Cloudflare challenge. Postings are in Polish or English.',
  },
  {
    host: 'www.karriere.at',
    // No homeoffice=true: it keeps Hybrid postings and drops Remote ones; the board has no date filter.
    url: 'https://www.karriere.at/jobs/{{slug}}?sort=date',
    scope: 'any',
    note: 'Austria. Newest first after the sponsored cards. Postings are mostly in German.',
  },
  {
    host: 'www.cv-library.co.uk',
    // No remote filter: the "Remote only" distance never reaches the search, and remote=1 or
    // remote=true empty it (2026-10-24). order=-posted is newest first, limit=100 the largest page.
    url: 'https://www.cv-library.co.uk/{{slug}}-jobs?posted={{days}}&order=-posted&limit=100',
    scope: 'any',
    // The board's own date menu (Last 24 hours to Last 30 days).
    days: dayMenu(1, 2, 3, 7, 15, 30),
    note: 'UK. No remote filter in the URL, so the work-type gate and the model decide.',
  },
  {
    host: 'duunitori.fi',
    // No remote or date filter: the remote facet keeps postings that mention remote work, mostly
    // hybrid ones, and emptied both searches on 2026-10-24; the URL takes no age.
    url: 'https://duunitori.fi/tyopaikat?haku={{keyword}}&order_by=date_posted',
    scope: 'any',
    note: 'Finland. Read through the browser: a plain fetch gets a 403 challenge. Postings are in Finnish or English.',
  },
  {
    host: 'www.totaljobs.com',
    // Only "<keyword>-developer" slugs honour wfh and postedWithin; /jobs/frontend ignores both (2026-10-24).
    url: 'https://www.totaljobs.com/jobs/{{slug}}?postedWithin={{days}}&wfh=1',
    slugSuffix: 'developer',
    scope: 'any',
    days: dayMenu(1, 3, 7, 14),
    note: 'UK, Work From Home only, newest first. Geo-walled outside the UK.',
  },
  {
    host: 'www.irishjobs.ie',
    url: 'https://www.irishjobs.ie/jobs/work-from-home/{{slug}}?postedWithin={{days}}&sort=2',
    scope: 'any',
    days: dayMenu(1, 3, 7, 14),
    note: 'Ireland, the Work From Home job type, newest first. Geo-walled outside Ireland.',
  },
  // The board's date menu is 24 hours or 7 days; age_3 is off it and let older postings through.
  {
    host: 'www.stepstone.de',
    url: 'https://www.stepstone.de/jobs/{{slug}}?ag={{days}}&orderByField=date',
    scope: 'any',
    days: [
      { days: 1, value: 'age_1' },
      { days: 7, value: 'age_7' },
    ],
    note: 'Germany, mostly German-language postings. No remote filter: "Nur Home-Office" matched almost nothing, so the work-type gate decides.',
  },
  // No date filter in the URL, so no {{days}}.
  {
    host: 'www.trademe.co.nz',
    url: 'https://www.trademe.co.nz/a/jobs/it/search?search_string={{keyword}}&sort_order=JobsLatestListingDesc',
    scope: 'software',
    note: 'New Zealand, the IT category, newest first. No remote filter: the work-type gate decides. A search with no result redirects to the jobs home ("fullstack" found none, "full stack" 8, 2026-10-24).',
  },
  // The board's date menu: Today, 3, 7, 14 days, and "Last 30 days", which the URL calls 31.
  {
    host: 'nz.seek.com',
    url: 'https://nz.seek.com/{{slug}}-jobs/remote?daterange={{days}}&sortmode=ListedDate',
    scope: 'any',
    days: [...dayMenu(1, 3, 7, 14), { days: 30, value: '31' }],
    note: 'New Zealand, remote only. Read through the browser: a plain fetch gets a 403 challenge.',
  },
  {
    host: 'au.seek.com',
    url: 'https://au.seek.com/{{slug}}-jobs/remote?daterange={{days}}&sortmode=ListedDate',
    scope: 'any',
    days: [...dayMenu(1, 3, 7, 14), { days: 30, value: '31' }],
    note: 'Australia, remote only, the same app as SEEK New Zealand. Not checked from Georgia, where Cloudflare walls the host.',
  },
  // remote=full is "Télétravail 100%"; its freshness menu emptied every remote search tried.
  {
    host: 'www.free-work.com',
    url: 'https://www.free-work.com/fr/tech-it/jobs?query={{keyword}}&remote=full&sort=date',
    scope: 'software',
    note: 'France, IT freelance missions and CDI jobs, fully remote only. Postings are in French, so they pass the language gate only with French in ALLOWED_LANGUAGES.',
  },
  {
    host: 'jobsearch.api.jobtechdev.se',
    // No remote=true: a phrase match that skipped all 3 postings the employer marked remote (2026-10-24).
    url: 'https://jobsearch.api.jobtechdev.se/search?q={{keyword}}&published-after={{days}}&sort=pubdate-desc&limit=100',
    scope: 'any',
    // published-after counts minutes, so each window is its day count in minutes.
    days: [1, 3, 7, 14, 30].map((days) => ({ days, value: String(days * 24 * 60) })),
    note: "Sweden's Platsbanken (Arbetsförmedlingen), read through its open search API. Postings are mostly in Swedish.",
  },
  // Occupation codes, not a keyword: a keyword matches occupation titles ("Frontend" found 1).
  // No date filter: remote or hybrid, the line held about 15 postings in all (2026-10-24).
  {
    host: 'www.jobbank.gc.ca',
    url: 'https://www.jobbank.gc.ca/jobsearch/jobsearch?fn21=21234&fn21=21232&fskl=15141&fskl=100000&sort=D',
    scope: 'software',
    note: 'Canada only: postings ask for Canadian work authorization. Web and software developers (NOC 21234, 21232), remote or hybrid, newest first.',
  },
  {
    host: 'www.tecnoempleo.com',
    // en_remoto=,1, is the "100% En remoto" facet; the only date filter is "Hoy" (ult_24h=1).
    url: 'https://www.tecnoempleo.com/ofertas-trabajo/?te={{keyword}}&en_remoto=,1,',
    scope: 'software',
    note: 'Spain only: remote postings are open to applicants in Spain. Postings are in Spanish, so they pass the language gate only with Spanish in ALLOWED_LANGUAGES.',
  },
  {
    host: 'candidat.francetravail.fr',
    url: 'https://candidat.francetravail.fr/offres/recherche?motsCles={{keyword}}&offresPartenaires=true&tri=1&emission={{days}}',
    scope: 'any',
    // The board's own date menu (un jour, trois jours, une semaine, deux semaines, un mois).
    days: dayMenu(1, 3, 7, 14, 31),
    note: 'France only, with no télétravail filter in the URL. Postings are in French, so they pass the language gate only with French in ALLOWED_LANGUAGES.',
  },
  // sort-by=date is newest first (sort=date is ignored); publication-date takes any number of days.
  {
    host: 'www.jobs.ch',
    url: 'https://www.jobs.ch/en/vacancies/?term={{keyword}}&sort-by=date&publication-date={{days}}',
    scope: 'any',
  },
  // sortBy=published is the board's "Default", newest first; its date menu sets no URL parameter.
  {
    host: 'justjoin.it',
    url: 'https://justjoin.it/job-offers/remote?keyword={{keyword}}&sortBy=published',
    scope: 'software',
  },
  {
    host: 'www.reed.co.uk',
    url: 'https://www.reed.co.uk/jobs/{{slug}}-jobs?dateCreatedOffSet={{days}}&workingOption=remote',
    scope: 'any',
    days: [
      { days: 1, value: 'today' },
      { days: 3, value: 'lastthreedays' },
      { days: 7, value: 'lastweek' },
      { days: 14, value: 'lasttwoweeks' },
    ],
    note: 'UK. Lists by relevance, since the URL takes no sort; a run reads the first page of 25.',
  },
  {
    host: 'www.jobillico.com',
    // imc1=1048576 is the "Show telecommuting jobs" toggle; the board has no date filter.
    url: 'https://www.jobillico.com/search-jobs?skwd={{keyword}}&imc1=1048576&sort=date',
    scope: 'any',
    note: "Canada, mostly Quebec. The telecommuting filter is the employer's own tick, set on hybrid postings too; many postings are in French.",
  },
];

const scopeRank = (scope: SiteScope): number => SITE_SCOPES.indexOf(scope);

/** The boards a search of this scope can use: its own and every wider one, best yield first. */
export function sitesForScope(scope: SiteScope): CatalogSite[] {
  return JOB_SITE_CATALOG.filter((site) => scopeRank(site.scope) <= scopeRank(scope));
}

/** Accents folded to their base letter, so "Développeur" slugs to developpeur rather than d-veloppeur. */
export const toSlug = (keyword: string): string =>
  keyword
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** What fills a board's search: the title and the age window the install keeps. */
export interface SearchTerms {
  keyword: string;
  days?: number;
}

/** The board's own value for the age window: the first menu entry that covers it, the widest
 *  when none does, or the count itself for a filter that takes any. 0 (no limit) is the default. */
export function fillDays(site: CatalogSite, days: number | undefined): string {
  const wanted = Math.max(1, Math.round(days || DEFAULT_MAX_AGE_DAYS));
  if (!site.days) return String(wanted);
  const step = site.days.find((s) => s.days >= wanted) ?? site.days[site.days.length - 1];
  return step.value;
}

const PLACEHOLDERS: Record<string, (site: CatalogSite, terms: SearchTerms) => string> = {
  '{{keyword}}': (_site, { keyword }) => encodeURIComponent(keyword.trim()),
  '{{slug}}': (site, { keyword }) => {
    const slug = toSlug(keyword);
    if (!site.slugSuffix || slug.endsWith(`-${site.slugSuffix}`)) return slug;
    return slug ? `${slug}-${site.slugSuffix}` : slug;
  },
  '{{days}}': (site, { days }) => fillDays(site, days),
};

/** The board's listing address for one search keyword, or null when the keyword gives the
 *  board nothing to put in its place: a blank, or a script the path cannot carry. */
export function buildSiteUrl(site: CatalogSite, terms: SearchTerms): string | null {
  let url = site.url;
  for (const [placeholder, fill] of Object.entries(PLACEHOLDERS)) {
    if (!url.includes(placeholder)) continue;
    const value = fill(site, terms);
    if (!value) return null;
    url = url.replaceAll(placeholder, value);
  }
  return url;
}

/** The board's addresses for every search keyword, each once; a fixed board is one address. */
export function buildSiteUrls(
  site: CatalogSite,
  keywords: readonly string[],
  days?: number,
): string[] {
  const urls = keywords.flatMap((keyword) => buildSiteUrl(site, { keyword, days }) ?? []);
  return [...new Set(urls)];
}

/** JOB_SITES text for these boards: each note as // lines, then its addresses. A board no
 *  keyword can address is left out. */
export function renderJobSites(
  sites: readonly CatalogSite[],
  keywords: readonly string[],
  days?: number,
): string {
  return sites
    .flatMap((site) => {
      const urls = buildSiteUrls(site, keywords, days);
      if (urls.length === 0) return [];
      const note = site.note ? `// ${site.note}\n` : '';
      return [`${note}${urls.join('\n')}`];
    })
    .join('\n\n');
}
