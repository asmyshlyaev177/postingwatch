import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, markdownOf, skipWithoutJobPosting } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const HOST = 'www.free-work.com';
// The French site only: /en-gb/ is a UK market with English row labels this handler does not read.
const POSTING_PATH = /^\/fr\/tech-it\/job-mission\/[^/]+\/[^/]+$/;
const SEARCH_PATH = /^\/fr\/tech-it\/jobs\/?$/;

/** The search and the postings; city listings, the forum, the blog and companies stay generic. */
export function isFreeworkPage(url: string): boolean {
  const u = parseUrl(url);
  if (u?.hostname !== HOST) return false;
  return SEARCH_PATH.test(u.pathname) || POSTING_PATH.test(u.pathname);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (u?.hostname !== HOST || !POSTING_PATH.test(u.pathname)) return null;
  return `${u.origin}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// The JSON-LD description is the first section only; "Profil recherché" and "Environnement de
// travail" follow as their own cards, missing from 12 of 13 postings' JSON-LD (2026-10-24).
function sectionsMarkdown(html: string): string | undefined {
  const $ = cheerio.load(html);
  const parts = $('.html-renderer')
    .toArray()
    .map((el) => {
      const heading = $(el).prev('h2').text().trim();
      const body = markdownOf($(el));
      return heading ? `## ${heading}\n\n${body}` : body;
    })
    .filter((part) => part.trim() !== '');
  return parts.length > 0 ? parts.join('\n\n') : undefined;
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return { ...generic, description: sectionsMarkdown(html) ?? generic.description };
}

const REMOTE_ROWS: Record<string, WorkType> = {
  'Télétravail 100%': 'remote',
  'Télétravail partiel': 'hybrid',
};

// The sidebar's facts grid hides the remote row when the employer picks "none" (the bundle's
// hasRemoteModeLabel), so a grid without one is on-site: 6 of 6 such postings, 2026-10-24.
function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  const rows = $('aside .grid .line-clamp-2')
    .toArray()
    .map((el) => $(el).text().replace(/\s+/g, ' ').trim());
  if (rows.length === 0) return [];
  const remoteRow = rows.find((row) => row.startsWith('Télétravail'));
  if (remoteRow === undefined) return ['on-site'];
  const type = REMOTE_ROWS[remoteRow];
  return type ? [type] : [];
}

// Plain HTTPS: 13 of 13 postings answered 200 with a JSON-LD JobPosting (2026-10-24).
// No JSON-LD work-type rung: TELECOMMUTE marks "Télétravail 100%" only, as the row does.
export const freeworkHandler: SiteHandler = {
  name: 'freework',
  requiredFields: ['company', 'posted', 'description', 'location', 'workType'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation: parseLocationGeneric,
  shouldSkipDetail: skipWithoutJobPosting,
  detailSource: { kind: DETAIL_SOURCE.http },
};
