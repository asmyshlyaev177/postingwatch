import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, extractDescriptionSections } from './detail-page.js';
import { readJobPostingsLd, parseUrl } from './html-utils.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

const ORIGIN = 'https://www.pracuj.pl';
// Any slug serves the posting by its id: `/praca/x,oferta,<id>` answered with it (2026-10-24).
const OFFER_PATH = /^\/praca\/[^/]+,oferta,\d+$/;

/** The searches and the postings, all under `/praca`; employer and advice pages stay generic. */
export function isPracujPage(url: string): boolean {
  const u = parseUrl(url);
  return u?.hostname === 'www.pracuj.pl' && /^\/praca(?:\/|$)/.test(u.pathname);
}

// Cards append `?s=<hash>&searchId=<id>`, which the key drops.
function offerLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (u?.origin !== ORIGIN || !OFFER_PATH.test(u.pathname)) return null;
  return `${ORIGIN}${u.pathname}`;
}

// A posting offered in several cities lists one card that links only its employer; the
// per-city links appear on click. Its offer id serves the posting under any slug.
const groupLink = (offerId: string | undefined): string | null =>
  offerId && /^\d+$/.test(offerId) ? `${ORIGIN}/praca/oferta,oferta,${offerId}` : null;

function parseListPageLinks(html: string, pageUrl = ORIGIN): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href], [data-test-location="multiple"][data-test-offerid]')
    .toArray()
    .map((el) =>
      el.tagName === 'a'
        ? offerLink($(el).attr('href') ?? '', pageUrl)
        : groupLink($(el).attr('data-test-offerid')),
    );
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// The posting's own sections; the employer profile, salary table and recruitment clauses are left out.
const DESCRIPTION_SECTIONS = [
  'about-project',
  'responsibilities',
  'requirements',
  'technologies',
  'work-organization',
  'development-practices',
  'offered',
  'benefits',
].map((name) => `[data-test="section-${name}"]`);

// The JSON-LD names the employer as a plain string, which the generic reader skips.
function companyOf(html: string): string | undefined {
  const org = readJobPostingsLd(cheerio.load(html))[0]?.hiringOrganization;
  return typeof org === 'string' && org.trim() ? org.trim() : undefined;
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
    company: companyOf(html) ?? generic.company,
    // The JSON-LD `description` is null on 5 of 5 postings (2026-10-24).
    description: extractDescriptionSections(html, DESCRIPTION_SECTIONS) ?? generic.description,
  };
}

// Labels, not the row's `-<code>` suffix: a posting with several modes reads `-many`.
// "Remote" is tested before "office", so "home office work" stays remote; mobile work is unknown.
const WORK_MODE_LABELS: ReadonlyArray<[RegExp, WorkType]> = [
  [/zdaln|home office|remote/i, 'remote'],
  [/hybryd|hybrid/i, 'hybrid'],
  [/stacjonarn|office|stationary/i, 'on-site'],
];

const workTypeOfLabel = (label: string): WorkType | undefined =>
  WORK_MODE_LABELS.find(([pattern]) => pattern.test(label))?.[1];

function parseWorkTypes(html: string): WorkType[] {
  const row = cheerio.load(html)('[data-test^="sections-benefit-work-modes"]').first().text();
  const types = row
    .split(',')
    .map(workTypeOfLabel)
    .filter((type): type is WorkType => type !== undefined);
  return [...new Set(types)];
}

// A remote posting names the area it hires in ("Cała Polska (praca zdalna)") in its own row,
// while the JSON-LD place is the employer's seat.
function parseLocation(html: string): string | null {
  const workplace = cheerio
    .load(html)('[data-test="sections-benefit-workplaces-wp"] [data-test="offer-badge-title"]')
    .first()
    .text()
    .trim();
  return workplace || parseLocationGeneric(html);
}

// An expired posting still answers 200 with its body, headed "ogłoszenie wygasło rok temu".
const shouldSkipDetail = (html: string): string | null =>
  /wygasł|expired/i.test(cheerio.load(html)('[data-test="section-duration-info"]').first().text())
    ? 'closed'
    : null;

// Every page goes through the browser: Cloudflare answers a plain request with its
// "Just a moment..." challenge, which a real browser clears (2026-10-24).
export const pracujHandler: SiteHandler = {
  name: 'pracuj',
  requiredFields: ['company', 'posted', 'description', 'location', 'workType'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
  shouldSkipDetail,
};
