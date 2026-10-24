import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric } from './detail-page.js';
import { parseLocationFor } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const MAIN_HOST = 'www.reed.co.uk';
const POSTING_PATH = /^\/jobs\/[^/]+\/\d+$/;

const isReedHost = (host: string): boolean => host === MAIN_HOST || host === 'reed.co.uk';

/** A host test: other sites carry reed.co.uk links in their query strings. */
export function isReedPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isReedHost(u.hostname);
}

// Cards link `?source=searchResults&sid=…&filter=…`; poster profiles (`/jobs/<co>/p123`) end in a letter.
function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isReedHost(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${MAIN_HOST}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

const WORKING_OPTIONS: Record<string, WorkType> = {
  remote: 'remote',
  hybrid: 'hybrid',
  'on-site': 'on-site',
};

// The badge is the one metadata item without a data-qa, so a location reading "Remote" is not it.
function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  const items = $('[data-qa="job-metadata"]').first().children('li:not([data-qa])').toArray();
  const types = items
    .map((li) => WORKING_OPTIONS[$(li).text().trim().toLowerCase()])
    .filter((type): type is WorkType => type !== undefined);
  return [...new Set(types)];
}

// An expired posting answers 410 with the site's error page under this heading (2026-10-24).
function shouldSkipDetail(html: string): string | null {
  const heading = cheerio.load(html)('h1').first().text().trim();
  return /^this job has expired$/i.test(heading) ? 'closed' : null;
}

// Plain HTTPS, and no DOM fallback: 25 of 25 postings answered 200 with a JSON-LD body as whole
// as the rendered one (2026-10-24). No JSON-LD work-type rung: TELECOMMUTE only repeats the badge.
export const reedHandler: SiteHandler = {
  name: 'reed',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage: parseDetailPageGeneric,
  parseWorkTypes,
  parseLocation: (html) => parseLocationFor(html, parseWorkTypes(html)),
  shouldSkipDetail,
  detailSource: { kind: DETAIL_SOURCE.http },
};
