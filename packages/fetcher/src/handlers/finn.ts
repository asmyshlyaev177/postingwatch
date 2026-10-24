import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, skipWithoutJobPosting } from './detail-page.js';
import { parseLocationFor } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'www.finn.no';
const POSTING_PATH = /^\/job\/ad\/\d+$/;

const isFinnHost = (host: string): boolean => host === MAIN_HOST || host === 'finn.no';

/** A host and path test: homes, cars and Torget share the host, and other sites carry finn links. */
export function isFinnJobPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isFinnHost(u.hostname) && u.pathname.startsWith('/job/');
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isFinnHost(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${MAIN_HOST}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}/job/search`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// The Hjemmekontor field's values link the search filter, whose code is steadier than the label:
// 1 "Delvis hjemmekontor", 2 "Kun hjemmekontor", 3 "Ingen hjemmekontor".
const HOME_OFFICE: Record<string, WorkType> = { '1': 'hybrid', '2': 'remote', '3': 'on-site' };

function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  const types = $('a[href*="home_office="]')
    .toArray()
    .map((el) => parseUrl($(el).attr('href') ?? '', `https://${MAIN_HOST}`))
    .map((u) => HOME_OFFICE[u?.searchParams.get('home_office') ?? '']);
  return [...new Set(types.filter((type): type is WorkType => type !== undefined))];
}

// Plain HTTPS: 18 of 18 postings answered 200 with a whole JSON-LD JobPosting (2026-10-24).
// No JSON-LD work-type rung: TELECOMMUTE sat on exactly the 6 "Kun hjemmekontor" postings.
export const finnHandler: SiteHandler = {
  name: 'finn',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage: parseDetailPageGeneric,
  parseWorkTypes,
  parseLocation: (html) => parseLocationFor(html, parseWorkTypes(html)),
  shouldSkipDetail: skipWithoutJobPosting,
  detailSource: { kind: DETAIL_SOURCE.http },
};
