import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric } from './detail-page.js';
import { readJobPostingsLd, parseUrl } from './html-utils.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

const MAIN_HOST = 'www.startupjobs.cz';
// Cards link `/nabidka/<id>/<slug>`; the bare id and a wrong slug 302 to that link (2026-10-24).
const POSTING_PATH = /^\/nabidka\/\d+(?:\/[^/]+)?$/;

const isStartupjobsHost = (host: string): boolean =>
  host === MAIN_HOST || host === 'startupjobs.cz';

/** A host test: other sites carry startupjobs.cz links in their query strings. */
export function isStartupjobsPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && isStartupjobsHost(u.hostname);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isStartupjobsHost(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${MAIN_HOST}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = `https://${MAIN_HOST}`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// The tag links name the work mode as the search filter's own value, Czech or English UI.
const WORK_MODE_PARAMS = ['pracovni-rezim', 'work-mode'];
const WORK_MODES: Record<string, WorkType> = {
  remote: 'remote',
  hybrid: 'hybrid',
  onsite: 'on-site',
};

function workModeOf(href: string): WorkType | undefined {
  const params = parseUrl(href, `https://${MAIN_HOST}`)?.searchParams;
  const value = WORK_MODE_PARAMS.map((name) => params?.get(name)).find(Boolean);
  return value ? WORK_MODES[value] : undefined;
}

// The served posting links its own modes only: 50 of 50 matched the search API's (2026-10-24).
function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  const types = $(WORK_MODE_PARAMS.map((name) => `a[href*="${name}="]`).join(','))
    .toArray()
    .map((el) => workModeOf($(el).attr('href') ?? ''))
    .filter((type): type is WorkType => type !== undefined);
  return [...new Set(types)];
}

const stringsOf = (values: unknown[]): string[] =>
  values.filter((v): v is string => typeof v === 'string' && v.length > 0);

function placeOf(place: unknown): string | null {
  if (!place || typeof place !== 'object') return null;
  const address = (place as Record<string, unknown>).address;
  if (!address || typeof address !== 'object') return null;
  const { addressLocality, addressRegion, addressCountry } = address as Record<string, unknown>;
  const parts = stringsOf([addressLocality, addressRegion, addressCountry]);
  return parts.length > 0 ? parts.join(', ') : null;
}

// Every place a posting names. A remote-only posting carries no jobLocation and names the
// applicants' country instead (5 of 5, 2026-10-24), which the generic reader takes.
function parseLocation(html: string): string | null {
  const places = readJobPostingsLd(cheerio.load(html)).flatMap(({ jobLocation }) =>
    Array.isArray(jobLocation) ? jobLocation : [jobLocation],
  );
  const named = places.map(placeOf).filter((place): place is string => place !== null);
  return named.length > 0 ? [...new Set(named)].join('; ') : parseLocationGeneric(html);
}

// An expired or closed posting answers 200 with "Nabídce vypršela platnost" and no JobPosting.
function shouldSkipDetail(html: string): string | null {
  return readJobPostingsLd(cheerio.load(html)).length > 0 ? null : 'closed';
}

// Plain HTTPS: 50 of 50 postings answered 200 with a JSON-LD body as whole as the rendered one
// (2026-10-24). No JSON-LD work-type rung: TELECOMMUTE marks remote-only postings, not all remote.
export const startupjobsHandler: SiteHandler = {
  name: 'startupjobs',
  requiredFields: ['company', 'posted', 'description', 'location', 'workType'],
  parseListPageLinks,
  parseDetailPage: parseDetailPageGeneric,
  parseWorkTypes,
  parseLocation,
  shouldSkipDetail,
  detailSource: { kind: DETAIL_SOURCE.http },
};
