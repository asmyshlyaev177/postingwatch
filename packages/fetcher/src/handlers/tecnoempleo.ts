import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import {
  parseDetailPageGeneric,
  extractDescription,
  skipWithoutJobPosting,
} from './detail-page.js';
import { parseUrl } from './html-utils.js';
import { parseApplicantCountry, parseLocationGeneric } from './location.js';
import { singleWorkType } from './work-type.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

const ORIGIN = 'https://www.tecnoempleo.com';
const HOSTS = new Set(['www.tecnoempleo.com', 'tecnoempleo.com']);
// `/<title slug>/<tech slug>/rf-<hex>`; any slugs serve the posting, the id alone does not.
const POSTING_PATH = /^\/[^/]+\/[^/]+\/rf-[0-9a-f]+$/;
const SEARCH_PATH = /^\/(?:ofertas-trabajo\/?|busqueda-empleo\.php)$/;

// A trailing slash answers 404 (checked 2026-10-24), so it is cut rather than kept.
const pathOf = (u: URL): string => u.pathname.replace(/\/$/, '');

/** The search and the postings; company pages (`/<co>/re-N`, `/<co>-trabajo`) stay generic. */
export function isTecnoempleoPage(url: string): boolean {
  const u = parseUrl(url);
  if (!u || !HOSTS.has(u.hostname)) return false;
  return SEARCH_PATH.test(u.pathname) || POSTING_PATH.test(pathOf(u));
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !HOSTS.has(u.hostname)) return null;
  const path = pathOf(u);
  return POSTING_PATH.test(path) ? `${ORIGIN}${path}` : null;
}

function parseListPageLinks(html: string, pageUrl = ORIGIN): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    // The JSON-LD copy strips every comma and line break; the rendered block keeps them.
    description:
      extractDescription(html, ['[itemprop="description"] > div']) ||
      generic.description ||
      undefined,
  };
}

// The value of the "Ubicación" row: "100% En remoto", "Madrid (Híbrido)", "Madrid (Presencial)",
// or "Sevilla - España" where the employer left it unstated (the search's "Sin especificar").
function locationRowText(html: string): string {
  const $ = cheerio.load(html);
  const row = $('li.list-item')
    .filter((_, li) => $(li).find('span.d-inline-block').first().text().trim() === 'Ubicación')
    .first();
  return row.find('span.float-end').first().text().replace(/\s+/g, ' ').trim();
}

// Over JSON-LD TELECOMMUTE: the two agreed on 30 of 30, and only the row tells hybrid from on-site.
const ARRANGEMENTS: ReadonlyArray<readonly [RegExp, WorkType]> = [
  [/^100% en remoto$/i, 'remote'],
  [/\(híbrido\)$/i, 'hybrid'],
  [/\(presencial\)$/i, 'on-site'],
];

function workTypeOf(html: string): WorkType | null {
  const stated = locationRowText(html);
  return ARRANGEMENTS.find(([pattern]) => pattern.test(stated))?.[1] ?? null;
}

// A remote posting's address is the employer's city (Madrid on 4 of 5, 2026-10-24); the country
// it is open to is `applicantLocationRequirements`, which only remote postings carry.
const parseLocation = (html: string): string | null =>
  parseApplicantCountry(html) ?? parseLocationGeneric(html);

// Plain HTTPS: 30 of 30 postings answered 200 with JSON-LD to a browser UA (2026-10-24).
// No workType in requiredFields: 12 of 30 Ubicación rows stated no arrangement.
export const tecnoempleoHandler: SiteHandler = {
  name: 'tecnoempleo',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(workTypeOf),
  parseLocation,
  shouldSkipDetail: skipWithoutJobPosting,
  detailSource: { kind: DETAIL_SOURCE.http },
};
