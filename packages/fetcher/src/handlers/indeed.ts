import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { parseWorkTypesJsonLd } from './work-type.js';
import type { SiteHandler } from './types.js';

/**
 * List pages link either to the canonical /viewjob?jk=HEXID or to the
 * /rc/clk?jk=HEXID click-tracker, which 302s. Rewriting the latter keeps the
 * scraper same-origin, where the CDP WebSocket survives.
 */
function parseListPageLinks(html: string, pageUrl = 'https://www.indeed.com'): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, pageUrl);
      if (!/(^|\.)indeed\./i.test(u.hostname)) return;

      const jk = u.searchParams.get('jk');
      if (!jk || !/^[a-z0-9]{8,}$/i.test(jk)) return;

      const normalized = `${u.origin}/viewjob?jk=${jk}`;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    } catch {
      // ignore malformed hrefs
    }
  });

  return urls;
}

// Selectors only for a page without JSON-LD: the redesign of 2026-09-20 hashed
// every class, and the description went missing for 3 days while JSON-LD held it.
const DESCRIPTION_SELECTORS = [
  '.simple-job-description-html',
  '#jobDescriptionText',
  '[data-testid="job-description"]',
  '[data-testid="jobDescription"]',
];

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
      generic.description ?? extractDescription(html, DESCRIPTION_SELECTORS) ?? undefined,
  };
}

// Every class is hashed, so the badge is matched on its whole text. Indeed marks
// fully remote postings TELECOMMUTE and leaves hybrid ones unmarked (3 of 3, 2026-10-03).
function parseWorkTypes(html: string): WorkType[] {
  const $ = cheerio.load(html);
  const badge = $('div, span').filter(
    (_, el) => $(el).children().length === 0 && $(el).text().trim() === 'Hybrid work',
  );
  return badge.length > 0 ? ['hybrid'] : parseWorkTypesJsonLd(html);
}

export const indeedHandler: SiteHandler = {
  name: 'indeed',
  requiredFields: ['location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation: parseLocationGeneric,
};
