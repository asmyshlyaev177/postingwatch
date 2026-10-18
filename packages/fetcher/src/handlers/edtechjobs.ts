import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { WorkType } from '@postingwatch/core/types';
import type { SiteHandler } from './types.js';

// Reached only through Google results, so there is no list page to parse.

// The board's "Role Snapshot" above is its own summary; the employer's text is .prose-job.
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    description: extractDescription(html, ['.prose-job']) ?? generic.description,
  };
}

const ARRANGEMENTS: Record<string, WorkType> = {
  remote: 'remote',
  hybrid: 'hybrid',
  'in-person': 'on-site',
};

// "In-Person - San Francisco" after the "Location: " label. The header chip and the
// similar-job cards repeat the same text for other postings, so only the label is read.
function parseWorkTypes(html: string): WorkType[] {
  if (!html) return [];
  const $ = cheerio.load(html);
  const labelSpan = $('span')
    .filter((_, el) => $(el).text().trim() === 'Location:')
    .first();
  const arrangement = labelSpan.next('span').text().split(' - ')[0].trim().toLowerCase();
  const type = ARRANGEMENTS[arrangement];
  return type ? [type] : [];
}

export const edtechjobsHandler: SiteHandler = {
  name: 'edtechjobs',
  requiredFields: ['company', 'posted', 'description', 'workType', 'location'],
  parseDetailPage,
  parseWorkTypes,
  parseLocation: parseLocationGeneric,
};
