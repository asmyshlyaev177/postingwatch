import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { descriptionMarkdown, extractDescriptionSections } from './detail-page.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';
import { parseUrl } from './html-utils.js';

const ORIGIN = 'https://www.jobbank.gc.ca';
const HOST = /^(?:www\.)?jobbank\.gc\.ca$/;
// Links carry a `;jsessionid=…` matrix parameter, which the URL parser keeps in the path.
const POSTING_PATH = /^\/jobsearch\/jobposting\/(\d+)(?:;[^/]*)?$/;
const SEARCH_PATH = /^\/jobsearch\/jobsearch(?:;[^/]*)?$/;

/** The search and the postings; market reports and the expired page stay generic. */
export function isJobbankPage(url: string): boolean {
  const u = parseUrl(url);
  if (!u || !HOST.test(u.hostname)) return false;
  return SEARCH_PATH.test(u.pathname) || POSTING_PATH.test(u.pathname);
}

function postingLink(href: string, base: string): string | null {
  const u = parseUrl(href, base);
  if (!u || !HOST.test(u.hostname)) return null;
  const id = POSTING_PATH.exec(u.pathname)?.[1];
  return id ? `${ORIGIN}/jobsearch/jobposting/${id}` : null;
}

function parseListPageLinks(html: string, pageUrl = ORIGIN): string[] {
  const $ = cheerio.load(html);
  const urls = $('a[href]')
    .toArray()
    .map((el) => postingLink($(el).attr('href') ?? '', pageUrl));
  return [...new Set(urls.filter((url): url is string => url !== null))];
}

const textOf = (el: { text(): string }): string => el.text().replace(/\s+/g, ' ').trim();

// A partner board's posting (Talent.com, ZipRecruiter…) links out to the original.
const isPartnerPosting = ($: cheerio.CheerioAPI): boolean => $('#externalJobLink').length > 0;

// The brief's rows are labelled for screen readers only ("Location", "Work location").
function briefValue($: cheerio.CheerioAPI, label: string): string {
  const row = $('.job-posting-brief li')
    .toArray()
    .find((li) => textOf($(li).children('.wb-inv').first()) === label);
  if (!row) return '';
  const value = $(row).clone();
  value.children('.wb-inv, [aria-hidden="true"]').remove();
  return textOf(value);
}

// The h1 is the NOC occupation Job Bank files a partner posting under ("Web developer");
// the partner's own title sits beside it.
function titleOf($: cheerio.CheerioAPI): string | undefined {
  const posted = $('.source-title-inner').first().clone();
  posted.find('.orig-title-label').remove();
  return textOf(posted) || textOf($('h1 [property="title"]').first()) || undefined;
}

const dateOf = ($: cheerio.CheerioAPI): string | undefined =>
  textOf($('[property="datePosted"]').first()).replace(/^Posted on\s*/i, '') || undefined;

// The employer's website link carries a screen-reader "This link will open in a new window".
function companyOf($: cheerio.CheerioAPI): string | undefined {
  const name = $('[property="hiringOrganization"] [property="name"]').first().clone();
  name.find('.wb-inv').remove();
  return textOf(name) || undefined;
}

// An employer's own posting is its requirements and who may apply (Canadian work authorization);
// a partner's is the original HTML Job Bank keeps escaped in a hidden span, cut at 4,000 chars.
function descriptionOf(html: string, $: cheerio.CheerioAPI): string | undefined {
  if (!isPartnerPosting($)) {
    const sections = ['.job-posting-detail-requirements', '.job-audience'];
    return extractDescriptionSections(html, sections) ?? undefined;
  }
  const relayed = $('[property="description"]').first().html() ?? '';
  return descriptionMarkdown(relayed) || undefined;
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  return {
    title: titleOf($),
    company: companyOf($),
    date: dateOf($),
    description: descriptionOf(html, $),
  };
}

// "On the road job" and "Frequent or cyclical relocation" map to none, so they read as unknown.
const WORK_LOCATIONS: Record<string, WorkType> = {
  remote: 'remote',
  hybrid: 'hybrid',
  'on site': 'on-site',
};

// Every partner posting reads "On site", 16 of 42 naming remote in their own title or text
// (2026-10-24), so only an employer's own posting is read.
function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  if (isPartnerPosting($)) return [];
  const type = WORK_LOCATIONS[briefValue($, 'Work location').toLowerCase()];
  return type ? [type] : [];
}

// The address glues street, city and postal code with no separator; a remote posting has
// none and reads "Remote based in <city>, <province>".
function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);
  const place = $('[property="joblocation"]').first();
  const city = [
    place.find('[property="addressLocality"]'),
    place.find('[property="addressRegion"]'),
  ]
    .map((el) => textOf(el.first()))
    .filter(Boolean)
    .join(', ');
  return (city || briefValue($, 'Location')).slice(0, 200) || null;
}

// An expired posting redirects to /jobsearch/jobpostingexpired, answered 410 with no posting.
const shouldSkipDetail = (html: string): string | null =>
  cheerio.load(html)('h1 [property="title"]').length > 0 ? null : 'closed';

// Plain HTTPS: 80 of 80 postings answered 200 to a browser UA (2026-10-24). No JSON-LD;
// the page marks its fields with RDFa `property` attributes, which outrank the classes.
export const jobbankHandler: SiteHandler = {
  name: 'jobbank',
  requiredFields: ['company', 'posted', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
  shouldSkipDetail,
  detailSource: { kind: DETAIL_SOURCE.http },
};
