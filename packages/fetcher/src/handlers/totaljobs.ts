import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric } from './detail-page.js';
import { parseLocationFor } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

// One StepStone app serves both boards with the same markup and link shape (2026-10-24).
const HOSTS = new Set(['www.totaljobs.com', 'totaljobs.com', 'www.irishjobs.ie', 'irishjobs.ie']);
const POSTING_PATH = /^\/job\/[^/]+\/[^/]+-job\d+$/;

/** A host test: other sites carry these boards' links in their query strings. */
export function isTotaljobsPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && HOSTS.has(u.hostname);
}

// Only the host the list was read from: each board lists its own postings.
function postingLink(href: string, page: URL): string | null {
  const u = parseUrl(href, page.href);
  if (!u || u.hostname !== page.hostname || !POSTING_PATH.test(u.pathname)) return null;
  return `${u.origin}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = 'https://www.totaljobs.com'): string[] {
  const $ = cheerio.load(html);
  const page = new URL(pageUrl);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', page));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

const ARRANGEMENTS: Record<string, WorkType> = {
  remote: 'remote',
  hybrid: 'hybrid',
  'on-site': 'on-site',
};

// The header row reads "<contract>; <arrangement>" ("Permanent Contract; Hybrid").
function parseWorkTypes(html: string): WorkType[] {
  const row = cheerio.load(html)('[data-at="metadata-contract-type"]').first().text();
  const types = row
    .split(';')
    .map((part) => ARRANGEMENTS[part.trim().toLowerCase()])
    .filter((type): type is WorkType => type !== undefined);
  return [...new Set(types)];
}

// Plain HTTPS: 12 of 12 postings on both hosts served a JSON-LD body equal to the rendered one
// (2026-10-24). No JSON-LD work-type rung: a Hybrid-badged posting carried TELECOMMUTE too.
export const totaljobsHandler: SiteHandler = {
  name: 'totaljobs',
  requiredFields: ['company', 'posted', 'description', 'location', 'workType'],
  parseListPageLinks,
  parseDetailPage: parseDetailPageGeneric,
  parseWorkTypes,
  parseLocation: (html) => parseLocationFor(html, parseWorkTypes(html)),
  detailSource: { kind: DETAIL_SOURCE.http },
};
