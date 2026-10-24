import * as cheerio from 'cheerio';
import {
  parseDetailPageGeneric,
  extractDescription,
  skipWithoutJobPosting,
} from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const ORIGIN = 'https://www.jobs.ch';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// One board under three interface languages; /it/ redirects to the German path.
const BOARD_ROOT = '/(?:en/vacancies|de/stellenangebote|fr/offres-emplois)/';
const POSTING_PATH = new RegExp(`^${BOARD_ROOT}detail/(${UUID})/?$`);
const SEARCH_PATH = new RegExp(`^${BOARD_ROOT}$`);

const isJobsChHost = (host: string): boolean => host === 'www.jobs.ch' || host === 'jobs.ch';

/** The search and the postings; company, salary and account pages stay generic. */
export function isJobsChPage(url: string): boolean {
  const u = parseUrl(url);
  if (!u || !isJobsChHost(u.hostname)) return false;
  return SEARCH_PATH.test(u.pathname) || POSTING_PATH.test(u.pathname);
}

// The language paths serve one posting, in English where the employer wrote it, so the
// English path keys it; without the trailing slash the board answers 301.
function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !isJobsChHost(u.hostname)) return null;
  const id = POSTING_PATH.exec(u.pathname)?.[1];
  return id ? `${ORIGIN}/en/vacancies/detail/${id}/` : null;
}

function parseListPageLinks(html: string, pageUrl = `${ORIGIN}/en/vacancies/`): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// The class names are generated per build; the `data-cy` test hooks are what stays put.
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  const $ = cheerio.load(html);
  return {
    ...generic,
    title: generic.title || $('[data-cy="vacancy-title"]').first().text().trim() || undefined,
    description:
      generic.description ||
      extractDescription(html, ['[data-cy="vacancy-description"]']) ||
      undefined,
  };
}

// Plain HTTPS: 22 of 22 postings answered 200 with a JSON-LD JobPosting (2026-10-24). No parseWorkTypes:
// no posting states an arrangement, and jobLocationType holds the employer's "Working from home" benefit.
export const jobschHandler: SiteHandler = {
  name: 'jobsch',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation: parseLocationGeneric,
  shouldSkipDetail: skipWithoutJobPosting,
  detailSource: { kind: DETAIL_SOURCE.http },
};
