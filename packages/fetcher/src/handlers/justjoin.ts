import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import {
  parseDetailPageGeneric,
  extractDescription,
  skipWithoutJobPosting,
} from './detail-page.js';
import { parseWorkTypesJsonLd } from './work-type.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const HOST = 'justjoin.it';
const OFFER_PATH = /^\/job-offer\/([a-z0-9-]+)\/?$/;
const BOARD_PATH = /^\/job-offers?(?:\/|$)/;

/** The searches and the postings; brand pages stay generic. */
export function isJustjoinPage(url: string): boolean {
  const u = parseUrl(url);
  return u?.hostname === HOST && BOARD_PATH.test(u.pathname);
}

// Promoted cards append `?promo=<slot>` to the same posting.
function offerLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (u?.hostname !== HOST) return null;
  const slug = OFFER_PATH.exec(u.pathname)?.[1];
  return slug ? `https://${HOST}/job-offer/${slug}` : null;
}

function parseListPageLinks(html: string, pageUrl = `https://${HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => offerLink($(el).attr('href') ?? '', pageUrl));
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
    // The JSON-LD carries the same text with its paragraphs glued ("about!Send us"), 6 of 6
    // pages (2026-10-24). Classes are hashed, so the block is found by its heading.
    description:
      extractDescription(html, ['h3:contains("Job description") + div']) || generic.description,
  };
}

// "Mobile" is a fourth facet value with no posting behind it (0 on 2026-10-24), left unknown.
const WORKPLACE: Record<string, WorkType> = {
  remote: 'remote',
  hybrid: 'hybrid',
  office: 'on-site',
};

// The badge row's icons are lucide classes; map-pinned marks the workplace badge.
function parseWorkTypes(html: string): WorkType[] {
  const label = cheerio.load(html)('svg.lucide-map-pinned').first().parent().next().text();
  const type = WORKPLACE[/^[a-z]+/.exec(label.trim().toLowerCase())?.[0] ?? ''];
  return type ? [type] : parseWorkTypesJsonLd(html);
}

// Plain HTTPS: 6 of 6 postings answered 200 with JSON-LD to a browser UA (2026-10-24).
export const justjoinHandler: SiteHandler = {
  name: 'justjoin',
  requiredFields: ['company', 'posted', 'description', 'location', 'workType'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation: parseLocationGeneric,
  shouldSkipDetail: skipWithoutJobPosting,
  detailSource: { kind: DETAIL_SOURCE.http },
};
