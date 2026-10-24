import { z } from 'zod';
import { descriptionMarkdown } from './detail-page.js';
import { DETAIL_SOURCE, LIST_SOURCE, type CachedPosting, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

/**
 * Nationale Vacaturebank (DPG Media). The site draws its search from an open JSON API, which answers
 * Node without the privacy gate or a cookie, so the list is a feed and its records are the postings.
 */

const SITE_HOST = 'www.nationalevacaturebank.nl';
const SEARCH_PATH = '/vacature/zoeken';
const API_JOBS =
  'https://api.nationalevacaturebank.nl/api/jobs/v3/sites/nationalevacaturebank.nl/jobs';
// The API's largest page; "frontend" matched 131 postings in all and "fullstack" 42 (2026-10-24).
const RESULT_LIMIT = 100;
const LIST_TIMEOUT_MS = 30_000;
// The site writes a filter as `filters[workingPlace][]=Hybride`; its bundle sends `workingPlace:Hybride`.
const SITE_FILTER = /^filters\[(\w+)\]\[\]$/;
const PASSED_PARAMS = new Set(['query', 'sort']);

const isNvbHost = (host: string): boolean =>
  host === SITE_HOST || host === 'nationalevacaturebank.nl';

/** A host test: other sites carry nationalevacaturebank.nl links in their query strings. */
export function isNvbPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isNvbHost(u.hostname);
}

// An unknown parameter would be dropped and widen the search, so it fails the line instead.
function apiUrlOf(lineUrl: string): string {
  const line = new URL(lineUrl);
  if (line.pathname !== SEARCH_PATH) throw new Error(`nvb: ${line.pathname} is not the search`);
  const api = new URL(API_JOBS);
  const filters = new Map<string, string[]>();
  for (const [name, value] of line.searchParams) {
    const filter = SITE_FILTER.exec(name)?.[1];
    if (filter) filters.set(filter, [...(filters.get(filter) ?? []), value]);
    else if (PASSED_PARAMS.has(name)) api.searchParams.set(name, value);
    else throw new Error(`nvb: the job-site line's "${name}" parameter is not supported`);
  }
  const filterList = [...filters].map(([name, values]) => `${name}:${values.join(',')}`);
  if (filterList.length > 0) api.searchParams.set('filters', filterList.join(' '));
  api.searchParams.set('page', '1');
  api.searchParams.set('limit', String(RESULT_LIMIT));
  return api.href;
}

const optionalText = z.string().nullish();
const jobSchema = z.object({
  title: z.string(),
  description: optionalText,
  startDate: optionalText,
  company: z.object({ name: optionalText }).nullish(),
  contractTypes: z.array(z.string()).nullish(),
  workLocation: z
    .object({
      city: optionalText,
      province: optionalText,
      country: z.object({ name: optionalText }).nullish(),
    })
    .nullish(),
  _links: z.object({ detail: z.object({ href: z.string() }) }),
});
type Job = z.infer<typeof jobSchema>;
const searchSchema = z.object({ _embedded: z.object({ jobs: z.array(z.unknown()) }) });

/** Postings by URL, per job-site line, so a line's next fetch replaces its own and no other's. */
const postingsByLine = new Map<string, Map<string, CachedPosting>>();

// 231 of 275 records escape their entities twice ("technologie&amp;euml;n", 2026-10-24).
const undoDoubleEscape = (html: string): string => html.replace(/&amp;(#?\w+;)/g, '&$1');

function postingOf(job: Job): CachedPosting {
  const company = job.company?.name ?? '';
  const place = job.workLocation;
  const location = [place?.city, place?.province, place?.country?.name].filter(Boolean).join(', ');
  const description = descriptionMarkdown(undoDoubleEscape(job.description ?? ''));
  const header = [job.title, company, location, job.contractTypes?.join(', ')]
    .filter(Boolean)
    .join(' — ');
  const posting: CachedPosting = {
    text: `${header}\n\n${description}`.trim(),
    title: job.title,
    description,
  };
  if (company) posting.company = company;
  if (job.startDate) posting.posted = job.startDate;
  if (location) posting.location = location;
  return posting;
}

// A posting page answers `/vacature/<uuid>/<slug>`; the bare id redirects there (301).
function postingUrlOf(job: Job): string | null {
  const u = parseUrl(job._links.detail.href);
  return u && isNvbHost(u.hostname) ? `https://${SITE_HOST}${u.pathname}` : null;
}

async function fetchListLinks(lineUrl: string): Promise<string[]> {
  const res = await fetch(apiUrlOf(lineUrl), {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`nvb search API answered ${res.status}`);
  const { _embedded } = searchSchema.parse(await res.json());
  const postings = new Map<string, CachedPosting>();
  for (const raw of _embedded.jobs) {
    const job = jobSchema.safeParse(raw);
    const url = job.success ? postingUrlOf(job.data) : null;
    if (job.success && url) postings.set(url, postingOf(job.data));
  }
  postingsByLine.set(lineUrl, postings);
  return [...postings.keys()];
}

async function readCachedPosting(url: string): Promise<CachedPosting | null> {
  for (const postings of postingsByLine.values()) {
    const posting = postings.get(url);
    if (posting) return posting;
  }
  return null;
}

// Cached, not http: a posting page needs the consent cookie and the record holds all it shows. No work
// type: `workingPlace` contradicted the text on 3 of 10 postings setting it (2026-10-24, CLAUDE.md).
export const nvbHandler: SiteHandler = {
  name: 'nvb',
  requiredFields: ['company', 'posted', 'description', 'location'],
  listSource: { kind: LIST_SOURCE.feed, fetchLinks: fetchListLinks },
  detailSource: { kind: DETAIL_SOURCE.cached, read: readCachedPosting },
};
