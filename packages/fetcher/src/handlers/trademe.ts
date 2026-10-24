import * as cheerio from 'cheerio';
import { parseDetailPageGeneric } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'www.trademe.co.nz';
const POSTING_PATH = /^\/a\/jobs\/(?:[^/]+\/)+listing\/\d+$/;

const isTrademeHost = (host: string): boolean => host === MAIN_HOST || host === 'trademe.co.nz';

/** A host and path test: property, motors and the marketplace share the host and their `/listing/` paths. */
export function isTrademeJobsPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isTrademeHost(u.hostname) && /^\/a\/jobs(?:\/|$)/.test(u.pathname);
}

// Cards link `?rsqid=<search id>`, which changes on every search.
function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isTrademeHost(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${MAIN_HOST}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// Plain HTTPS: the served posting carries a whole JobPosting JSON-LD (4 of 4 through a NZ exit,
// 2026-10-24). No work type: neither the page nor the JSON-LD states an arrangement.
export const trademeHandler: SiteHandler = {
  name: 'trademe',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage: parseDetailPageGeneric,
  parseLocation: parseLocationGeneric,
  detailSource: { kind: DETAIL_SOURCE.http },
};
