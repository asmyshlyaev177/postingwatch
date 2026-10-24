import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

const POSTING_PATH = /^\/job-openings\/[a-z0-9-]+--[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// The clamp wrapper holds the employer's text without the "Show more" toggle; the Sep 2026
// pages name it by class, the Oct ones by test id.
const DESCRIPTION_SELECTORS = [
  '[data-testid="description-clamp-wrapper"]',
  '[data-testid="svx-description-container-inner"] .description-clamp-wrapper',
];

/** Postings on the host the list was read from, which a test server replaces. */
function parseListPageLinks(html: string, pageUrl = 'https://www.monster.com'): string[] {
  const $ = cheerio.load(html);
  const { host } = new URL(pageUrl);
  const urls = new Set<string>();
  $('a[href]').each((_, el) => {
    try {
      const u = new URL($(el).attr('href') ?? '', pageUrl);
      if (u.host === host && POSTING_PATH.test(u.pathname)) urls.add(`${u.origin}${u.pathname}`);
    } catch {
      /* ignore malformed hrefs */
    }
  });
  return [...urls];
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
    // The JSON-LD copy ends in Monster's own skill tags and an "undefined: <company>" line.
    description: extractDescription(html, DESCRIPTION_SELECTORS) ?? generic.description,
  };
}

// Browser detail source: the WAF answers a plain request with a 403 (2026-10-24).
// No parseWorkTypes: the "Remote" flag and JSON-LD TELECOMMUTE mark hybrid postings too.
export const monsterHandler: SiteHandler = {
  name: 'monster',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation: parseLocationGeneric,
};
