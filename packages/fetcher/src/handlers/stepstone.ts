import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, extractDescriptionSections } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { singleWorkType, workTypeFromLocationText } from './work-type.js';
import type { SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

// The group's country boards share one platform; only stepstone.de answered from a VPN exit
// (2026-10-24), stepstone.be gave "Access denied", the rest were not tried.
const GROUP_HOST = /^(?:www\.)?stepstone\.(?:de|at|be|nl|fr)$/;
// The first segment is the board's word for job ads ("stellenangebote" on .de), so it is not pinned.
const POSTING_PATH = /^\/[a-z-]+--[^/]+--\d+-inline\.html$/i;

/** A host test: other sites carry StepStone links in their query strings. */
export function isStepstonePage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && GROUP_HOST.test(u.hostname);
}

// Cards link `?rltr=<rank>_<page>_…`, a ranking tracker, so the path alone keys a posting.
function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !GROUP_HOST.test(u.hostname) || !POSTING_PATH.test(u.pathname)) return null;
  return `${u.origin}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = 'https://www.stepstone.de'): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// Classes are generated (`res-*`, `job-ad-display-*`); the `data-at` hooks are what stays.
// The page's recommendation cards carry their own data-at names, so these match the header only.
const headerText = ($: cheerio.CheerioAPI, at: string): string =>
  $(`[data-at="${at}"]`).first().text().replace(/\s+/g, ' ').trim();

const DESCRIPTION_SECTIONS = ['introduction', 'description', 'profile', 'benefits'].map(
  (part) => `[data-at="section-text-${part}-content"]`,
);

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  const $ = cheerio.load(html);
  return {
    title: generic.title || headerText($, 'header-job-title') || undefined,
    company: generic.company || headerText($, 'metadata-company-name') || undefined,
    date: generic.date,
    description:
      generic.description || extractDescriptionSections(html, DESCRIPTION_SECTIONS) || undefined,
  };
}

// The JSON-LD address holds one city of a multi-city posting ("Hannover" for five offices).
function parseLocation(html: string): string | null {
  return headerText(cheerio.load(html), 'metadata-location') || parseLocationGeneric(html);
}

// Employers list "Home Office" as one of their places beside the offices.
const HOME_OFFICE_PLACE = /^home[\s-]?office$/i;

// Only the typed place: "Homeoffice möglich" also sat on an on-site posting (CLAUDE.md, 2026-10-24),
// and no posting sets jobLocationType.
function readWorkType(html: string): WorkType | null {
  const location = headerText(cheerio.load(html), 'metadata-location');
  const stated = workTypeFromLocationText(location);
  if (stated) return stated;
  const places = location.split(',').map((place) => place.trim());
  return places.some((place) => HOME_OFFICE_PLACE.test(place)) ? 'remote' : null;
}

// Browser detail: the board runs Akamai Bot Manager (its sensor script on a first load), and a plain
// fetch could not be checked from Georgia; the browser read 6 of 6 postings via a VPN (2026-10-24).
export const stepstoneHandler: SiteHandler = {
  name: 'stepstone',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
