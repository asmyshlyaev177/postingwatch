import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, extractDescriptionSections } from './detail-page.js';
import { readJobPostingsLd, parseUrl } from './html-utils.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

const ORIGIN = 'https://theprotocol.it';
const OFFER_PATH = /^\/szczegoly\/praca\/[^/]+,oferta,[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** The searches (`/filtry/…`, `/praca?kw=…`) and the postings; company and salary pages stay generic. */
export function isTheprotocolPage(url: string): boolean {
  const u = parseUrl(url);
  return (
    u?.hostname === 'theprotocol.it' && /^\/(?:praca$|filtry\/|szczegoly\/praca\/)/.test(u.pathname)
  );
}

// Cards append `?s=<hash>&searchId=<uuid>`, which the key drops.
function parseListPageLinks(html: string, pageUrl = ORIGIN): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => parseUrl($(el).attr('href') ?? '', pageUrl))
    .filter((u): u is URL => u?.origin === ORIGIN && OFFER_PATH.test(u.pathname))
    .map((u) => `${ORIGIN}${u.pathname}`);
  return [...new Set(urls)];
}

// The posting's own sections; the employer profile, salary table and recruitment stages are left out.
const DESCRIPTION_SECTIONS = [
  'about-project',
  'responsibilities',
  'requirements',
  'technologies',
  'work-organization',
  'development-practices',
  'offered',
  'training-space',
  'benefits',
].map((name) => `[data-test="section-${name}"]`);

// The full text is in the DOM behind each "więcej" / "more" toggle, whose label would join it;
// the work-style tags are bare spans that would read "in houseagilescrum".
function descriptionOf(html: string): string | null {
  const $ = cheerio.load(html);
  $('button').remove();
  $('[data-with-ellipse]').wrap('<li></li>');
  return extractDescriptionSections($.html(), DESCRIPTION_SECTIONS);
}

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
    // The JSON-LD description stops at four sections: no project, work organization or benefits.
    description: descriptionOf(html) ?? generic.description,
  };
}

// The labels the board prints, in Polish and on English postings (2026-10-24, 207 cards).
const WORK_MODE_LABELS: Readonly<Record<string, WorkType>> = {
  zdalna: 'remote',
  remote: 'remote',
  hybrydowa: 'hybrid',
  hybrid: 'hybrid',
  stacjonarna: 'on-site',
  'full office': 'on-site',
};

function parseWorkTypes(html: string): WorkType[] {
  const row = cheerio.load(html)('[data-test="content-workModes"]').first().text();
  const types = row
    .split('•')
    .map((label) => WORK_MODE_LABELS[label.trim().toLowerCase()])
    .filter((type): type is WorkType => type !== undefined);
  return [...new Set(types)];
}

// An unknown offer id answers 200 with "Nie znaleźliśmy oferty, której szukasz" and no JobPosting.
const shouldSkipDetail = (html: string): string | null =>
  cheerio.load(html)('[data-test="text-offerNotFound"]').length > 0 ? 'closed' : null;

// The JSON-LD place is the employer's seat, which a remote-only posting keeps (pracuj, same platform).
function parseLocation(html: string): string | null {
  const modes = parseWorkTypes(html);
  if (modes.length === 1 && modes[0] === 'remote') return null;
  return parseLocationGeneric(html);
}

// Every page goes through the browser: Cloudflare answers a plain request with its
// "Just a moment..." challenge, which a real browser clears (2026-10-24).
export const theprotocolHandler: SiteHandler = {
  name: 'theprotocol',
  requiredFields: ['company', 'posted', 'description', 'location', 'workType'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  // The JSON-LD place, the employer's seat; the page shows no hiring area for remote postings.
  parseLocation: parseLocation,
  shouldSkipDetail,
};
