import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { workTypeFromLocationText } from '../handlers/work-type.js';

/**
 * The keyless ATS vendor boards. What earns an entry, and who is excluded and
 * why: see CLAUDE.md and ATS-APIS.md.
 */

export type AtsJob = {
  url: string;
  title: string;
  company: string;
  /** Epoch ms, or 0 when the payload carries no date. */
  postedAt: number;
  location: string;
  workType: WorkType | null;
  descriptionHtml: string;
};

type AtsProvider = {
  name: string;
  /** Board token from one of this provider's job URLs, or null. */
  tokenFromUrl: (url: string) => string | null;
  listUrl: (token: string) => string;
  parse: (payload: unknown, token: string) => AtsJob[];
  /** XML rather than JSON, so the poller hands `parse` the raw text. */
  format?: 'xml';
  /** What the list omits, fetched per surviving job: a body, or Workable's workplace. */
  hydrate?: (job: AtsJob) => Promise<Partial<Pick<AtsJob, 'descriptionHtml' | 'workType'>>>;
  /**
   * A cross-customer search, for the one vendor that publishes one. It needs no
   * board list at all, so it reaches employers the registry has never seen —
   * and the per-board path above stays as the fallback for when it fails.
   */
  listAll?: (opts: GlobalSearchOptions) => Promise<AtsJob[]>;
  /** What the vendor documents; only SmartRecruiters does. Unset takes the shared default. */
  limits?: { concurrency: number; perSecond?: number };
  /** The `site:` domains the Google sweep finds this vendor's boards under, its only route to new ones. */
  searchSites?: readonly string[];
};

type GlobalSearchOptions = {
  /** Title/description terms, searched one at a time and merged. */
  terms: string[];
  /** 0 = no limit. */
  maxAgeDays: number;
  /** Narrow at the source when nothing but remote work is wanted. */
  remoteOnly: boolean;
};

export const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const VENDOR_TIMEOUT_MS = 15_000;
const epoch = (v: unknown): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const parsed = Date.parse(str(v));
  return Number.isNaN(parsed) ? 0 : parsed;
};

/** For providers publishing one boolean per arrangement instead of a label. */
function workTypeFromFlags(flags: {
  remote?: unknown;
  hybrid?: unknown;
  onSite?: unknown;
}): WorkType | null {
  if (flags.remote === true) return 'remote';
  if (flags.hybrid === true) return 'hybrid';
  if (flags.onSite === true) return 'on-site';
  return null;
}

/** Vendor workplace labels vary in case and spelling; anything else is unknown. */
export function normalizeWorkType(raw: string): WorkType | null {
  const key = raw.toLowerCase().replace(/[^a-z]/g, '');
  if (key === 'remote' || key === 'fullyremote' || key === 'remotelocation') return 'remote';
  if (key === 'hybrid') return 'hybrid';
  if (key === 'onsite' || key === 'inoffice' || key === 'inperson') return 'on-site';
  return null;
}

/** "acme-labs" → "Acme Labs", so blacklist and title-dedup have a company name. */
export function companyFromToken(token: string): string {
  return token
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** Captures group 1 of `re`, or null. */
const capture =
  (re: RegExp) =>
  (url: string): string | null => {
    const token = re.exec(url)?.[1];
    return token ? decodeURIComponent(token) : null;
  };

// EU boards are served by the same boards-api.
const GREENHOUSE_POSTING =
  /^https?:\/\/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/([^/?#]+)\/jobs\/(\d+)/;

const greenhouse: AtsProvider = {
  name: 'greenhouse',
  searchSites: ['greenhouse.io'],
  tokenFromUrl: capture(
    /^https?:\/\/(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/([^/?#]+)\/jobs\//,
  ),
  // Without `content=true` the list is a tenth of the size (okta: 397KB against
  // 4.1MB), and the body is fetched per surviving job instead.
  listUrl: (token) => `https://boards-api.greenhouse.io/v1/boards/${token}/jobs`,
  parse: (payload, token) =>
    list(record(payload)?.jobs).flatMap((raw) => {
      const job = record(raw);
      if (!job) return [];
      const id = str(job.id) || String(job.id ?? '');
      if (!id) return [];
      const location = str(record(job.location)?.name);
      return {
        // Not absolute_url — that is the employer's careers page, a second URL
        // shape for the same job. Dedup keys on the canonical board URL.
        url: `https://job-boards.greenhouse.io/${token}/jobs/${id}`,
        title: str(job.title),
        company: str(job.company_name) || companyFromToken(token),
        postedAt: epoch(job.first_published) || epoch(job.updated_at),
        location,
        // No work-type field: the place's own Remote or Hybrid words, as the board page's handler reads them.
        workType: workTypeFromLocationText(location),
        // Greenhouse double-escapes the body into an HTML-entity blob.
        descriptionHtml: decodeEntities(str(job.content)),
      };
    }),
  hydrate: async (job) => {
    const [, token, id] = GREENHOUSE_POSTING.exec(job.url) ?? [];
    if (job.descriptionHtml || !token || !id) return {};
    const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs/${id}`, {
      signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
    });
    if (!res.ok) return {};
    return { descriptionHtml: decodeEntities(str(record(await res.json())?.content)) };
  },
};

const lever: AtsProvider = {
  name: 'lever',
  searchSites: ['lever.co'],
  tokenFromUrl: capture(/^https?:\/\/jobs\.lever\.co\/([^/?#]+)\/[^/?#]+/),
  listUrl: (token) => `https://api.lever.co/v0/postings/${token}?mode=json`,
  parse: (payload, token) =>
    list(payload).flatMap((raw) => {
      const job = record(raw);
      const url = str(job?.hostedUrl);
      if (!job || !url) return [];
      return {
        url,
        title: str(job.text),
        company: companyFromToken(token),
        postedAt: epoch(job.createdAt),
        location: str(record(job.categories)?.location) || str(job.country),
        workType: normalizeWorkType(str(job.workplaceType)),
        descriptionHtml: `${str(job.description)}${str(job.additional)}`,
      };
    }),
};

// An EU account lives on Lever's EU instance alone: api.lever.co answers 404 for it (2026-10-23).
const leverEu: AtsProvider = {
  ...lever,
  name: 'lever-eu',
  searchSites: ['jobs.eu.lever.co'],
  tokenFromUrl: capture(/^https?:\/\/jobs\.eu\.lever\.co\/([^/?#]+)\/[^/?#]+/),
  listUrl: (token) => `https://api.eu.lever.co/v0/postings/${token}?mode=json`,
};

const ashby: AtsProvider = {
  name: 'ashby',
  searchSites: ['ashbyhq.com'],
  tokenFromUrl: capture(/^https?:\/\/jobs\.ashbyhq\.com\/([^/?#]+)\/[^/?#]+/),
  listUrl: (token) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}`,
  parse: (payload, token) =>
    list(record(payload)?.jobs).flatMap((raw) => {
      const job = record(raw);
      const url = str(job?.jobUrl);
      if (!job || !url) return [];
      const secondary = list(job.secondaryLocations)
        .map((l) => str(record(l)?.location))
        .filter(Boolean);
      return {
        url,
        title: str(job.title),
        company: companyFromToken(token),
        postedAt: epoch(job.publishedAt),
        location: [str(job.location), ...secondary].filter(Boolean).join(', '),
        // isRemote is no fallback: it is set on hybrid postings too (37 of 37, 2026-10-03).
        workType: normalizeWorkType(str(job.workplaceType)),
        descriptionHtml: str(job.descriptionHtml),
      };
    }),
};

const smartrecruiters: AtsProvider = {
  name: 'smartrecruiters',
  searchSites: ['smartrecruiters.com'],
  tokenFromUrl: capture(/^https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/([^/?#]+)\/\d/),
  listUrl: (token) =>
    `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings?limit=100`,
  // Documented: 10 req/s, 8 concurrent. Held under both.
  limits: { concurrency: 6, perSecond: 8 },
  parse: (payload, token) =>
    list(record(payload)?.content).flatMap((raw) => {
      const job = record(raw);
      const id = str(job?.id);
      if (!job || !id) return [];
      const loc = record(job.location);
      return {
        url: `https://jobs.smartrecruiters.com/${token}/${id}`,
        title: str(job.name),
        company: str(record(job.company)?.name) || companyFromToken(token),
        postedAt: epoch(job.releasedDate),
        location: [str(loc?.city), str(loc?.region), str(loc?.country).toUpperCase()]
          .filter(Boolean)
          .join(', '),
        // No on-site flag: its pages say on_site wherever both flags are false (29 of 29, 2026-10-03).
        workType: workTypeFromFlags({
          remote: loc?.remote,
          hybrid: loc?.hybrid,
          onSite: loc?.remote === false && loc?.hybrid === false,
        }),
        // The list carries no body; hydrate() fetches it for survivors only.
        descriptionHtml: '',
      };
    }),
  hydrate: async (job) => {
    const [, token, id] = /smartrecruiters\.com\/([^/?#]+)\/(\d+)/.exec(job.url) ?? [];
    if (job.descriptionHtml || !token || !id) return {};
    const res = await fetch(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(token)}/postings/${id}`,
      { signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS) },
    );
    if (!res.ok) return {};
    const sections = record(record(record(await res.json())?.jobAd)?.sections);
    const descriptionHtml = Object.values(sections ?? {})
      .map((s) => str(record(s)?.text))
      .filter(Boolean)
      .join('\n');
    return { descriptionHtml };
  },
};

// The posting page that names its account, as Google finds it; the widget's shortlink names none.
const WORKABLE_POSTING = /^https?:\/\/apply\.workable\.com\/([^/?#]+)\/j\/([^/?#]+)/;

/** The workplace from the job's own record: `telecommuting: false` covers on-site and hybrid alike. */
async function workableWorkplace(job: AtsJob): Promise<{ workType?: WorkType | null }> {
  const [, account, code] = WORKABLE_POSTING.exec(job.url) ?? [];
  if (job.workType || !account || !code) return {};
  const res = await fetch(`https://apply.workable.com/api/v1/accounts/${account}/jobs/${code}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
  }).catch(() => null);
  // Fails open: the posting goes on with its workplace unknown, as before this read existed.
  const payload: unknown = res?.ok ? await res.json().catch(() => null) : null;
  return { workType: normalizeWorkType(str(record(payload)?.workplace)) };
}

const workable: AtsProvider = {
  name: 'workable',
  // Only the apply.workable.com/<account>/j/<code> shape names the account;
  // jobs.workable.com/view/<code> does not, so those URLs discover nothing.
  tokenFromUrl: capture(/^https?:\/\/apply\.workable\.com\/([^/?#]+)\/j\//),
  listUrl: (token) =>
    `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(token)}?details=true`,
  // No searchSites: this search already reads Workable whole, and a jobs.workable.com/view result names no account.
  listAll: async (opts) => {
    const byUrl = new Map<string, AtsJob>();
    for (const term of opts.terms) {
      let pageToken: string | undefined;
      for (let page = 0; page < WORKABLE_MAX_PAGES; page++) {
        const res = await fetch(workableSearchUrl(term, opts, pageToken), {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) break;
        const payload = record(await res.json());
        for (const raw of list(payload?.jobs)) {
          const job = parseWorkableSearchJob(raw);
          if (job) byUrl.set(job.url, job);
        }
        pageToken = str(payload?.nextPageToken) || undefined;
        if (!pageToken) break;
      }
    }
    return [...byUrl.values()];
  },
  parse: (payload, token) => {
    const account = record(payload);
    const company = str(account?.name) || companyFromToken(token);
    return list(account?.jobs).flatMap((raw) => {
      const job = record(raw);
      const code = str(job?.shortcode) || /\/j\/([^/?#]+)/.exec(str(job?.shortlink))?.[1];
      if (!job || !code) return [];
      return {
        url: `https://apply.workable.com/${encodeURIComponent(token)}/j/${code}/`,
        title: str(job.title),
        company,
        postedAt: epoch(job.published_on),
        location: [str(job.city), str(job.state), str(job.country)].filter(Boolean).join(', '),
        workType: job.telecommuting === true ? 'remote' : null,
        descriptionHtml: str(job.description),
      };
    });
  },
  hydrate: workableWorkplace,
};

// The API rejects limit > 20 with a 400, and pages through an opaque token.
const WORKABLE_SEARCH_URL = 'https://jobs.workable.com/api/v1/jobs';
const WORKABLE_PAGE_SIZE = 20;
const WORKABLE_MAX_PAGES = 25;

function workableSearchUrl(
  term: string,
  opts: GlobalSearchOptions,
  pageToken: string | undefined,
): string {
  const params = new URLSearchParams({ query: term, limit: String(WORKABLE_PAGE_SIZE) });
  if (opts.maxAgeDays > 0) params.set('day_range', String(opts.maxAgeDays));
  if (opts.remoteOnly) params.set('workplace', 'remote');
  if (pageToken) params.set('pageToken', pageToken);
  return `${WORKABLE_SEARCH_URL}?${params.toString()}`;
}

/** One global job from the search payload, whose shape differs from a board's. */
export function parseWorkableSearchJob(raw: unknown): AtsJob | null {
  const job = record(raw);
  const url = str(job?.url);
  if (!job || !url) return null;
  const loc = record(job.location);
  return {
    url,
    title: str(job.title),
    company: str(record(job.company)?.title),
    postedAt: epoch(job.created),
    location: [str(loc?.city), str(loc?.subregion), str(loc?.countryName)]
      .filter(Boolean)
      .join(', '),
    workType: normalizeWorkType(str(job.workplace)),
    descriptionHtml: `${str(job.description)}${str(job.requirementsSection)}${str(job.benefitsSection)}`,
  };
}

const recruitee: AtsProvider = {
  name: 'recruitee',
  searchSites: ['recruitee.com'],
  tokenFromUrl: capture(/^https?:\/\/([a-z0-9-]+)\.recruitee\.com\//i),
  listUrl: (token) => `https://${token}.recruitee.com/api/offers/`,
  parse: (payload, token) =>
    list(record(payload)?.offers).flatMap((raw) => {
      const job = record(raw);
      const slug = str(job?.slug);
      if (!job || !slug) return [];
      return {
        // careers_url points at the company's own domain, a second URL shape for
        // the same posting; the board URL is the one dedup already keys on.
        url: `https://${token}.recruitee.com/o/${slug}`,
        title: str(job.title),
        company: str(job.company_name) || companyFromToken(token),
        postedAt: epoch(str(job.published_at).replace(' UTC', 'Z').replace(' ', 'T')),
        location: [str(job.city), str(job.country)].filter(Boolean).join(', '),
        workType: workTypeFromFlags({
          remote: job.remote,
          hybrid: job.hybrid,
          onSite: job.on_site,
        }),
        descriptionHtml: `${str(job.description)}${str(job.requirements)}`,
      };
    }),
};

const dayforce: AtsProvider = {
  name: 'dayforce',
  searchSites: ['jobs.dayforcehcm.com'],
  tokenFromUrl: capture(/^https?:\/\/jobs\.dayforcehcm\.com\/[^/]+\/([^/?#]+)\//i),
  listUrl: (token) => `https://www.dayforcehcm.com/api/${encodeURIComponent(token)}/V1/JobFeeds`,
  parse: (payload, token) =>
    list(payload).flatMap((raw) => {
      const job = record(raw);
      const url = str(job?.JobDetailsUrl);
      if (!job || !url) return [];
      return {
        url,
        title: str(job.Title),
        company: str(job.CompanyName) || str(job.ParentCompanyName) || companyFromToken(token),
        postedAt: epoch(job.DatePosted),
        location: [str(job.City), str(job.State), str(job.Country)].filter(Boolean).join(', '),
        workType: job.IsVirtualLocation === true ? 'remote' : null,
        descriptionHtml: str(job.Description),
      };
    }),
};

const breezy: AtsProvider = {
  name: 'breezy',
  searchSites: ['breezy.hr'],
  tokenFromUrl: capture(/^https?:\/\/([a-z0-9-]+)\.breezy\.hr\/p\//i),
  listUrl: (token) => `https://${token}.breezy.hr/json?verbose=true`,
  parse: (payload, token) =>
    list(payload).flatMap((raw) => {
      const job = record(raw);
      const url = str(job?.url);
      if (!job || !url) return [];
      const location = record(job.location);
      return {
        url,
        title: str(job.name),
        company: str(job.company) || str(record(job.company)?.name) || companyFromToken(token),
        postedAt: epoch(job.published_date),
        location: str(location?.name),
        // Not is_remote, which hybrid positions set too (15 of 16, 2026-10-03).
        workType: normalizeWorkType(str(record(location?.remote_details)?.value)),
        descriptionHtml: str(job.description),
      };
    }),
};

const teamtailor: AtsProvider = {
  name: 'teamtailor',
  searchSites: ['teamtailor.com'],
  tokenFromUrl: capture(/^https?:\/\/([a-z0-9-]+)\.teamtailor\.com\/jobs\//i),
  // JSON Feed 1.1, each item carrying the schema.org JobPosting the page renders.
  listUrl: (token) => `https://${token}.teamtailor.com/jobs.json`,
  parse: (payload, token) =>
    list(record(payload)?.items).flatMap((raw) => {
      const job = record(raw);
      const url = str(job?.url);
      if (!job || !url) return [];
      const posting = record(job._jobposting);
      const place = record(list(posting?.jobLocation)[0]) ?? record(posting?.jobLocation);
      const address = record(place?.address);
      return {
        url,
        title: str(job.title),
        company: str(record(posting?.hiringOrganization)?.name) || companyFromToken(token),
        postedAt: epoch(job.date_published) || epoch(posting?.datePosted),
        location: [str(address?.addressLocality), str(address?.addressCountry)]
          .filter(Boolean)
          .join(', '),
        workType: null,
        descriptionHtml: str(job.content_html),
      };
    }),
};

const gem: AtsProvider = {
  name: 'gem',
  searchSites: ['jobs.gem.com'],
  tokenFromUrl: capture(/^https?:\/\/jobs\.gem\.com\/([^/?#]+)\/\d/i),
  listUrl: (token) => `https://api.gem.com/job_board/v0/${encodeURIComponent(token)}/job_posts/`,
  // Greenhouse-shaped, down to the field names, but the body is raw HTML here.
  parse: (payload, token) =>
    list(payload).flatMap((raw) => {
      const job = record(raw);
      const url = str(job?.absolute_url);
      if (!job || !url) return [];
      return {
        url,
        title: str(job.title),
        company: companyFromToken(token),
        postedAt: epoch(job.first_published_at) || epoch(job.created_at),
        location: str(record(job.location)?.name),
        workType: normalizeWorkType(str(job.location_type)),
        descriptionHtml: str(job.content),
      };
    }),
};

const pinpoint: AtsProvider = {
  name: 'pinpoint',
  searchSites: ['pinpointhq.com'],
  tokenFromUrl: capture(/^https?:\/\/([a-z0-9-]+)\.pinpointhq\.com\//i),
  listUrl: (token) => `https://${token}.pinpointhq.com/postings.json`,
  parse: (payload, token) =>
    list(record(payload)?.data).flatMap((raw) => {
      const job = record(raw);
      const url = str(job?.url);
      if (!job || !url) return [];
      const loc = record(job.location);
      return {
        url,
        title: str(job.title),
        // A Pinpoint token is a vanity subdomain ("workwithus"), not a company
        // slug, and nothing in the feed names the employer — so this is a guess.
        company: companyFromToken(token),
        // The feed dates the application deadline, never the publication.
        postedAt: 0,
        location: [str(loc?.city), str(loc?.province)].filter(Boolean).join(', ') || str(loc?.name),
        workType: normalizeWorkType(str(job.workplace_type)),
        descriptionHtml: `${str(job.description)}${str(job.key_responsibilities)}`,
      };
    }),
};

const personio: AtsProvider = {
  name: 'personio',
  searchSites: ['jobs.personio.de', 'jobs.personio.com'],
  format: 'xml',
  tokenFromUrl: capture(/^https?:\/\/([a-z0-9-]+)\.jobs\.personio\.(?:de|com)\//i),
  listUrl: (token) => `https://${token}.jobs.personio.de/xml`,
  // The only one of these six that rate-limits: two of five tenant probes
  // answered 429, with an HTML body rather than a Retry-After.
  limits: { concurrency: 4, perSecond: 4 },
  parse: (payload, token) => {
    const $ = cheerio.load(str(payload), { xml: true });
    return $('position')
      .toArray()
      .flatMap((el) => {
        const position = $(el);
        const id = position.children('id').text().trim();
        const title = position.children('name').text().trim();
        if (!id || !title) return [];
        // The body is a list of name/value sections. Flattening their text runs
        // each heading into the paragraph it labels.
        const descriptionHtml = position
          .find('jobDescription')
          .toArray()
          .map((section) => {
            const heading = $(section).children('name').text().trim();
            return `<h3>${heading}</h3>${$(section).children('value').text().trim()}`;
          })
          .join('');
        return {
          url: `https://${token}.jobs.personio.de/job/${id}`,
          title,
          company: position.children('subcompany').text().trim() || companyFromToken(token),
          postedAt: epoch(position.children('createdAt').text().trim()),
          // `children`, not `find`: additionalOffices nests a second <office>.
          location: position.children('office').text().trim(),
          workType: null,
          descriptionHtml,
        };
      });
  },
};

/** Greenhouse ships `content` HTML-entity-encoded; everything else is raw HTML. */
function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, '&');
}

export const PROVIDERS: AtsProvider[] = [
  greenhouse,
  lever,
  leverEu,
  ashby,
  smartrecruiters,
  workable,
  recruitee,
  dayforce,
  breezy,
  teamtailor,
  gem,
  pinpoint,
  personio,
];

export const providerByName = (name: string): AtsProvider | undefined =>
  PROVIDERS.find((p) => p.name === name);

/** The provider and board token a job URL belongs to, or null. */
export function boardFromUrl(url: string): { provider: string; token: string } | null {
  for (const provider of PROVIDERS) {
    const token = provider.tokenFromUrl(url);
    if (token) return { provider: provider.name, token };
  }
  return null;
}
