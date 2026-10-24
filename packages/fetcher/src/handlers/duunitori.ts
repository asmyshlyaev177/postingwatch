import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'duunitori.fi';
// `/tyopaikat/tyo/<slug>-<id>`; the card's favourite button is the same path plus `/lisaa_suosikkeihin`.
const POSTING_PATH = /^\/tyopaikat\/tyo\/[^/]+-\d+$/;

const isDuunitoriHost = (host: string): boolean =>
  host === MAIN_HOST || host === `www.${MAIN_HOST}`;

/** A host test: other sites carry duunitori.fi links in their query strings. */
export function isDuunitoriPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isDuunitoriHost(u.hostname);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isDuunitoriHost(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${MAIN_HOST}${u.pathname}`;
}

// Results only: the promoted cards after them ("gtm-recommendation", sales and care jobs on a
// "fullstack" search) and the article carousel link postings too (2026-10-24).
function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a.gtm-search-result[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// The header's first element is the company, a link when the board has its page and a plain
// span otherwise; the JSON-LD name is lowercased and reads "ei tietoa" (no information) on 2 of 9.
function headerCompany($: cheerio.CheerioAPI): string | undefined {
  const name = $('#main-content p.header__info').first().children().first().text().trim();
  return name || undefined;
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const generic = parseDetailPageGeneric(html);
  return {
    // The JSON-LD title is the occupation the board filed it under ("ohjelmistokehittäjä"), 9 of 9.
    title: $('#main-content h1').first().text().trim() || undefined,
    company: headerCompany($),
    date: generic.date,
    // The JSON-LD holds the same text with its lists and bold flattened to line breaks.
    description:
      extractDescription(html, ['.description--jobentry']) ?? generic.description ?? undefined,
  };
}

// The browser for every page: Cloudflare answers a plain fetch with a 403 challenge (2026-10-24).
// No parseWorkTypes: 5 of 7 postings under the remote facet's "etätyö" tag were hybrid (CLAUDE.md).
export const duunitoriHandler: SiteHandler = {
  name: 'duunitori',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation: parseLocationGeneric,
};
