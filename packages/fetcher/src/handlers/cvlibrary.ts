import * as cheerio from 'cheerio';
import { parseDetailPageGeneric } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'www.cv-library.co.uk';
const POSTING_PATH = /^\/job\/\d+(?:\/[^/]+)?$/;

const isCvLibraryHost = (host: string): boolean =>
  host === MAIN_HOST || host === 'cv-library.co.uk';

/** A host test: other sites carry cv-library.co.uk links in their query strings. */
export function isCvLibraryPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isCvLibraryHost(u.hostname);
}

// The search appends `?jobId=…&search_id=…` to the card it previews.
function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isCvLibraryHost(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${MAIN_HOST}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// The h1's column holds the byline and the facts row; "Similar jobs" cards reuse the same data-qa.
const headerField = (html: string, selector: string): string | undefined => {
  const $ = cheerio.load(html);
  const text = $('[data-qa="job-title"]').first().parent().find(selector).first().text().trim();
  return text || undefined;
};

// The JSON-LD hiringOrganization reads "confidential" on every posting (4 of 4, 2026-10-24).
function parseDetailPage(html: string): ReturnType<typeof parseDetailPageGeneric> {
  return {
    ...parseDetailPageGeneric(html),
    company: headerField(html, '[data-qa="company-name-link"]'),
  };
}

// A remote-ticked posting's JSON-LD address is the country alone, while the header names the town.
const parseLocation = (html: string): string | null =>
  headerField(html, '[data-qa="job-view-location"]') ?? parseLocationGeneric(html);

// An expired posting answers 410 with a search page around this module (2026-10-24).
const shouldSkipDetail = (html: string): string | null =>
  cheerio.load(html)('[data-qa="expired-job-title"]').length > 0 ? 'closed' : null;

// Plain HTTPS: the served page holds the whole posting (4 of 4, 2026-10-24). No work type: the
// remote tick (JSON-LD TELECOMMUTE) sat on postings asking for office days (handlers/CLAUDE.md).
export const cvlibraryHandler: SiteHandler = {
  name: 'cvlibrary',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
  shouldSkipDetail,
  detailSource: { kind: DETAIL_SOURCE.http },
};
