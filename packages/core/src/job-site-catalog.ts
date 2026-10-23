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
  /** Ticked when the wizard lists it: the boards that pass most postings (Alex, 2026-10-09). */
  ticked?: boolean;
}

/** A menu whose URL values are the day counts themselves. */
const dayMenu = (...days: number[]): DayStep[] => days.map((d) => ({ days: d, value: String(d) }));

/** Every board a handler reads, as a search of any field would walk it, best yield first:
 *  the order is measured on the live store (query and figures in CLAUDE.md). */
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
  '{{slug}}': (_site, { keyword }) => toSlug(keyword),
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
