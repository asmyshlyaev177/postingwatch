import * as cheerio from 'cheerio';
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

export const recruiteeHandler: SiteHandler = {
  parseDetailPage,
  parseLocation,
};
