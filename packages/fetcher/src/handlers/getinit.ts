import * as cheerio from 'cheerio';
import { z } from 'zod';
import { extractDescriptionSections, parseDetailPageGeneric } from './detail-page.js';
import { readJobPostingsLd, parseUrl } from './html-utils.js';
import { DETAIL_SOURCE, LIST_SOURCE, type SiteHandler } from './types.js';

const ORIGIN = 'https://www.get-in-it.de';
const HOSTS = new Set(['www.get-in-it.de', 'get-in-it.de']);
const SEARCH_API = `${ORIGIN}/api/v2/open/job/search`;
const POSTING_PATH = /^\/jobsuche\/p\d+$/;
const LIST_TIMEOUT_MS = 30_000;
// The whole board held 3,475 postings and the API answered a limit of 5,000 in one call (2026-10-24);
// the page itself renders 39 and loads the rest from this API behind "Mehr anzeigen".
const RESULT_LIMIT = 5_000;

// The search page's own parameter names, mapped to the API filters its bundle sends. The board has no
// keyword search; these two are the filters the job-site lines use.
const API_FILTER_OF: Record<string, string> = {
  thematicPriority: 'filter[thematic_priority][]',
  homeOffice: 'filter[homeOffice][]',
};

const searchSchema = z.object({
  items: z.object({ results: z.array(z.object({ url: z.string() })) }),
});

/** A host test: other sites carry get-in-it.de links in their query strings. */
export function isGetinitPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && HOSTS.has(u.hostname);
}

// An unknown parameter would be dropped and widen the search, so it fails the line instead.
function searchApiUrl(lineUrl: string): string {
  const api = new URL(SEARCH_API);
  for (const [name, value] of new URL(lineUrl).searchParams) {
    const filter = API_FILTER_OF[name];
    if (!filter)
      throw new Error(`get in IT: the job-site line's "${name}" filter is not supported`);
    api.searchParams.append(filter, value);
  }
  api.searchParams.set('start', '0');
  api.searchParams.set('limit', String(RESULT_LIMIT));
  return api.toString();
}

async function fetchListLinks(lineUrl: string): Promise<string[]> {
  // The API answers 400 without the header: "API calls MUST have the header `X-Requested-With`".
  const res = await fetch(searchApiUrl(lineUrl), {
    headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`get in IT search answered ${res.status}`);
  const { items } = searchSchema.parse(await res.json());
  const urls = items.results
    .map(({ url }) => parseUrl(url, ORIGIN))
    .filter((u): u is URL => u !== null && POSTING_PATH.test(u.pathname))
    .map((u) => `${ORIGIN}${u.pathname}`);
  return [...new Set(urls)];
}

// Both the premium and the basic layout hold the posting in these sections, and nothing else does;
// the JSON-LD copy glues its lists into one line ("Einsatzort## Hamburg").
const DESCRIPTION_SECTIONS = ['section[data-section-name]'];

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    description: extractDescriptionSections(html, DESCRIPTION_SECTIONS) ?? generic.description,
  };
}

// The JSON-LD address names the offices but drops "bundesweit" (nationwide), which the header keeps.
function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);
  const line = $('[class*="JobHeaderRegular_jobLocation__"]').first().text();
  return line.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim() || null;
}

// A withdrawn posting redirects (307) to its company's page or the search, neither with a JobPosting.
const shouldSkipDetail = (html: string): string | null =>
  readJobPostingsLd(cheerio.load(html)).length > 0 ? null : 'closed';

// No work type: the "Home-Office" badge sat on remote and hybrid postings alike and a hybrid one went
// without it (6 read, 2026-10-24); the JSON-LD sets no jobLocationType (CLAUDE.md).
export const getinitHandler: SiteHandler = {
  name: 'getinit',
  requiredFields: ['company', 'posted', 'description', 'location'],
  listSource: { kind: LIST_SOURCE.feed, fetchLinks: fetchListLinks },
  detailSource: { kind: DETAIL_SOURCE.http },
  parseDetailPage,
  parseLocation,
  shouldSkipDetail,
};
