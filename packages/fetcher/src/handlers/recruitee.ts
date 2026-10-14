import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { normalizeWorkType } from '../ats/providers.js';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

// React career sites shipping a JobPosting JSON-LD in <head>. Without it the
// description falls back to the stable custom-css-style-job-description hook.
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    description:
      generic.description ??
      extractDescription(html, ['[class*="custom-css-style-job-description"]']) ??
      undefined,
  };
}

function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);
  const loc = $('[class*="custom-css-style-job-location"]')
    .first()
    .text()
    .replace(/\s+/g, ' ')
    .trim();
  return loc || parseLocationGeneric(html);
}

// The chips under the title carry hashed classes. The place chips may start
// with "Remote, " too, so only a chip that is wholly an arrangement counts.
function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  const chips = $('h1 + ul > li').map((_, li) => normalizeWorkType($(li).text().trim()));
  return [...new Set(chips.get().filter((type): type is WorkType => type !== null))];
}

export const recruiteeHandler: SiteHandler = {
  name: 'recruitee',
  requiredFields: ['location'],
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
};
