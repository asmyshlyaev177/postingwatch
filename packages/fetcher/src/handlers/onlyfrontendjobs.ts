import * as cheerio from 'cheerio';
import { isRelativeDate } from '@postingwatch/core/linkedin-rules';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, extractDescription, extractProseBlock } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

// Reached only through Google results, so there is no list page to parse.

const DAY_WORD = /^(?:today|yesterday)$/i;

const ARRANGEMENTS: Record<string, WorkType> = {
  remote: 'remote',
  hybrid: 'hybrid',
  'on-site': 'on-site',
  onsite: 'on-site',
  'in-office': 'on-site',
};

type Header = { company?: string; place?: string; line: string[] };

// <h1/><div><a href="/companies/…">Co</a><span>Place</span>…</div><p>Remote · Senior · 3 days ago</p>
function readHeader(html: string): Header {
  const $ = cheerio.load(html);
  const chips = $('h1').first().next('div');
  const company = chips.children('a[href^="/companies/"]').first().text().trim();
  const place = chips.children('span').first().text().trim();
  const line = chips.next('p').text().split('·');
  return {
    company: company || undefined,
    place: place || undefined,
    line: line.map((part) => part.trim()).filter(Boolean),
  };
}

// The exact date sits only in Next.js flight data, which the detail readers strip. Pages lacking
// JSON-LD were the 14-day-old ones, whose capped "14 days ago" still fails any shorter age gate.
function postedDate(header: Header): string | undefined {
  const label = header.line.at(-1);
  if (!label) return undefined;
  return isRelativeDate(label) || DAY_WORD.test(label) ? label : undefined;
}

// .prose is the board's own rewrite ("🏢 About …"); the Quick Take summary sits above it.
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  if (!html) return {};
  const generic = parseDetailPageGeneric(html);
  const header = readHeader(html);
  const h1 = cheerio.load(html)('h1').first().text().trim();
  return {
    title: generic.title ?? (h1 || undefined),
    company: generic.company ?? header.company,
    date: generic.date ?? postedDate(header),
    description:
      generic.description ??
      extractDescription(html, ['.prose']) ??
      extractProseBlock(html) ??
      undefined,
  };
}

// The similar-job cards below repeat "Hybrid" and "Remote" for other postings, so only the header is read.
function parseWorkTypes(html: string): WorkType[] {
  if (!html) return [];
  const arrangement = readHeader(html).line[0]?.toLowerCase() ?? '';
  const type = ARRANGEMENTS[arrangement];
  return type ? [type] : [];
}

// The JSON-LD shortens "Remote - Australia" to "AU", and pages without it name no place at all.
function parseLocation(html: string): string | null {
  if (!html) return null;
  return readHeader(html).place ?? parseLocationGeneric(html);
}

export const onlyfrontendjobsHandler: SiteHandler = {
  name: 'onlyfrontendjobs',
  requiredFields: ['company', 'posted', 'description', 'workType'],
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
};
