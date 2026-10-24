import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, skipWithoutJobPosting } from './detail-page.js';
import { readJobPostingsLd, parseUrl } from './html-utils.js';
import { singleWorkType } from './work-type.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

const MAIN_HOST = 'www.karriere.at';
// Keyword and city pages share /jobs/ (`/jobs/frontend/wien`, `/jobs/3d-designer`); a posting is a bare number.
const POSTING_PATH = /^\/jobs\/\d+$/;

const isKarriereHost = (host: string): boolean => host === MAIN_HOST || host === 'karriere.at';

/** A host test: other sites carry karriere.at links in their query strings. */
export function isKarrierePage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isKarriereHost(u.hostname);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isKarriereHost(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${MAIN_HOST}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// The label follows the posting's language; the value is English in both (2026-10-24).
const WORK_MODEL_LABELS = new Set(['arbeitsmodell', 'work model']);
const WORK_MODELS: Record<string, WorkType> = {
  remote: 'remote',
  hybrid: 'hybrid',
  'on-site': 'on-site',
};

// Only the key-fact box. A branded posting's "Homeoffice möglich" badge is the isHomeOffice flag,
// on for 21 of 21 Hybrid boxes and off for 3 of 3 Remote ones (2026-10-24), so it is no rung.
function readWorkModel(html: string): WorkType | null {
  const $ = cheerio.load(html);
  const row = $('.keyfactbox__sectionItem')
    .toArray()
    .find((item) => WORK_MODEL_LABELS.has($(item).find('dt').text().trim().toLowerCase()));
  if (!row) return null;
  return WORK_MODELS[$(row).find('dd').text().trim().toLowerCase()] ?? null;
}

const stringsOf = (values: unknown[]): string[] =>
  values.filter((v): v is string => typeof v === 'string' && v.length > 0);

// "Wien, Wien, AT" reads "Wien, AT": a city that is its own state repeats in the region.
function placeOf(place: unknown): string | null {
  if (!place || typeof place !== 'object') return null;
  const address = (place as Record<string, unknown>).address;
  if (!address || typeof address !== 'object') return null;
  const { addressLocality, addressRegion, addressCountry } = address as Record<string, unknown>;
  const parts = stringsOf([addressLocality, addressRegion, addressCountry]);
  const distinct = parts.filter((part, i) => part !== parts[i - 1]);
  return distinct.length > 0 ? distinct.join(', ') : null;
}

// 15 of 71 postings named several places (2026-10-24), so every one is reported.
function parseLocation(html: string): string | null {
  const places = readJobPostingsLd(cheerio.load(html)).flatMap((posting) => {
    const { jobLocation } = posting;
    return Array.isArray(jobLocation) ? jobLocation : [jobLocation];
  });
  const named = places.map(placeOf).filter((place): place is string => place !== null);
  return named.length > 0 ? [...new Set(named)].join('; ') : null;
}

// Plain HTTPS: 71 of 71 postings answered 200 with a JSON-LD JobPosting (2026-10-24). Its
// description is the only whole one, since a branded posting renders inside an iframe's srcdoc.
export const karriereHandler: SiteHandler = {
  name: 'karriere',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage: parseDetailPageGeneric,
  parseWorkTypes: singleWorkType(readWorkModel),
  parseLocation,
  // A withdrawn id answers 404 and an expired one redirects to a keyword search (2026-10-24).
  shouldSkipDetail: skipWithoutJobPosting,
  detailSource: { kind: DETAIL_SOURCE.http },
};
