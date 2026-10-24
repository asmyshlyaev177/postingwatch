import * as cheerio from 'cheerio';
import { parseDetailPageGeneric } from './detail-page.js';
import { readJobPostingsLd, parseUrl } from './html-utils.js';
import { parseWorkTypesJsonLd } from './work-type.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

const ORIGIN = 'https://www.net-empregos.com';
const HOST = /^(?:www\.)?net-empregos\.com$/;
// The slug is part of the address: /<id>/ alone opens a keyword search for the number.
const POSTING_PATH = /^\/(\d+)\/([^/]+)\/?$/;

/** A host test: other sites carry net-empregos links in their query strings. */
export function isNetempregosPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && HOST.test(u.hostname);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !HOST.test(u.hostname)) return null;
  const match = POSTING_PATH.exec(u.pathname);
  return match ? `${ORIGIN}/${match[1]}/${match[2]}/` : null;
}

// A short result page appends "Ofertas de Emprego Semelhantes" cards after `.related-Jobs`;
// they are unrelated to the search.
function parseListPageLinks(html: string, pageUrl = ORIGIN): string[] {
  const $ = cheerio.load(html);
  const related = new Set($('.related-Jobs').nextAll('.job-item').toArray());
  const urls = $('.job-item')
    .toArray()
    .filter((card) => !related.has(card))
    .flatMap((card) => $(card).find('a[href]').toArray())
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// datePosted reads "2026-10-24 15:42 UTC", and the time is the server's clock at the fetch:
// every posting read the same minute (2026-10-24).
function parseDetailPage(html: string): ReturnType<typeof parseDetailPageGeneric> {
  const page = parseDetailPageGeneric(html);
  return { ...page, date: /^\d{4}-\d{2}-\d{2}/.exec(page.date ?? '')?.[0] ?? page.date };
}

const zoneOf = (posting: Record<string, unknown>): string => {
  const place = posting.jobLocation as { address?: { addressLocality?: unknown } } | undefined;
  const zone = place?.address?.addressLocality;
  return typeof zone === 'string' ? zone.trim() : '';
};

// The location is the search form's zone menu: a district, "( Todas as Zonas )" when the
// posting names none, "Estrangeiro - <country>" or "Outros Locais - Estrangeiro".
function parseLocation(html: string): string | null {
  const zone = readJobPostingsLd(cheerio.load(html)).map(zoneOf).find(Boolean) ?? '';
  if (!zone || zone.startsWith('(') || zone.startsWith('Outros Locais')) return null;
  const abroad = /^Estrangeiro - (.+)$/.exec(zone)?.[1];
  return abroad ?? `${zone}, Portugal`;
}

// A posting the board no longer runs still renders, with "Esta oferta já não está activa" and no
// JSON-LD; an unknown id answers 200 with a keyword search (2026-10-24).
const shouldSkipDetail = (html: string): string | null =>
  readJobPostingsLd(cheerio.load(html)).length > 0 ? null : 'closed';

// Plain HTTPS: 22 of 22 postings answered 200 with a JSON-LD JobPosting (2026-10-24). Its only
// arrangement is TELECOMMUTE, set by the "Teletrabalho" contract type (17 of 17).
export const netempregosHandler: SiteHandler = {
  name: 'netempregos',
  requiredFields: ['company', 'posted', 'description'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: parseWorkTypesJsonLd,
  parseLocation,
  shouldSkipDetail,
  detailSource: { kind: DETAIL_SOURCE.http },
};
