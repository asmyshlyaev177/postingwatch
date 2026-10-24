import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { extractDescription } from './detail-page.js';
import type { SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

// One app on two countries' hosts; the bare and www. domains 308 to the country host.
const COUNTRY_HOSTS: Record<string, string> = {
  'nz.seek.com': 'nz.seek.com',
  'www.seek.co.nz': 'nz.seek.com',
  'seek.co.nz': 'nz.seek.com',
  'au.seek.com': 'au.seek.com',
  'www.seek.com.au': 'au.seek.com',
  'seek.com.au': 'au.seek.com',
};
const POSTING_PATH = /^\/job\/\d+$/;

/** A host test: the employer site and help centre are other apps, and other sites carry SEEK links. */
export function isSeekPage(url: string): boolean {
  const u = parseUrl(url);
  return u !== null && u.hostname in COUNTRY_HOSTS;
}

// Cards link `?type=standard&ref=search-standalone#sol=…` three times each.
function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  const host = u ? COUNTRY_HOSTS[u.hostname] : undefined;
  if (!u || !host || !POSTING_PATH.test(u.pathname)) return null;
  return `https://${host}${u.pathname}`;
}

function parseListPageLinks(html: string, pageUrl = 'https://nz.seek.com'): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

// Classes are hashed per build; the data-automation hooks are SEEK's own test anchors.
const field = (html: string, name: string): string | undefined => {
  const text = cheerio.load(html)(`[data-automation="${name}"]`).first().text().trim();
  return text || undefined;
};

// The exact listedAt time lives only in the app state, which the browser's extractors strip.
function postedLine(html: string): string | undefined {
  const $ = cheerio.load(html);
  const line = $('[data-automation="jobDetailsPage"] span')
    .toArray()
    .map((el) => $(el).text().trim())
    .find((text) => /^Posted \S/.test(text));
  return line?.slice('Posted '.length);
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  return {
    title: field(html, 'job-detail-title'),
    company: field(html, 'advertiser-name'),
    date: postedLine(html),
    description: extractDescription(html, ['[data-automation="jobAdDetails"]']) ?? undefined,
  };
}

// SEEK's arrangement labels, printed after the place: "Auckland (Remote)".
const ARRANGEMENTS: Record<string, WorkType> = {
  Remote: 'remote',
  Hybrid: 'hybrid',
  'On-site': 'on-site',
};

function locationLine(html: string): { place: string; workType?: WorkType } | null {
  const line = field(html, 'job-detail-location');
  if (!line) return null;
  const [, place, label] = /^(.*\S)\s*\(([^()]+)\)$/.exec(line) ?? [];
  const workType = label ? ARRANGEMENTS[label] : undefined;
  return place && workType ? { place, workType } : { place: line };
}

// An on-site posting prints no label (3 of 3 checked, 2026-10-24), so on-site reads as unknown.
function parseWorkTypes(html: string): WorkType[] {
  const workType = locationLine(html)?.workType;
  return workType ? [workType] : [];
}

const parseLocation = (html: string): string | null => locationLine(html)?.place ?? null;

// A withdrawn posting answers 200 with this panel in place of the ad (2026-10-24).
const shouldSkipDetail = (html: string): string | null =>
  cheerio.load(html)('[data-automation="expiredJobPage"]').length > 0 ? 'closed' : null;

// Browser detail source: a plain fetch gets a 403 challenge page on both hosts. No JSON-LD on any
// posting; SEEK_REDUX_DATA and SEEK_APOLLO_DATA hold the facts but are scripts, which the extractors drop.
export const seekHandler: SiteHandler = {
  name: 'seek',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
  shouldSkipDetail,
};
