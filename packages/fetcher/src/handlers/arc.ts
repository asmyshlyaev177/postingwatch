import * as cheerio from 'cheerio';
import { extractDescription } from './detail-page.js';
import { waitForStableText } from './wait-content.js';
import type { SiteHandler } from './types.js';

const BASE = 'https://arc.dev';

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a.job-title[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!href) return;
    const absolute = href.startsWith('http') ? href : `${BASE}${href}`;
    if (!seen.has(absolute)) {
      seen.add(absolute);
      urls.push(absolute);
    }
  });

  return urls;
}

// Arc's own `.details` summary is excluded deliberately — it misleads the
// location classifier on globally-hired roles. See CLAUDE.md.
const DESCRIPTION_SELECTORS = ['#tab-job-details', '#tab-content-container', '.right-col'];

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const title = $('h1').first().text().trim() || undefined;

  // "<Company> | <tagline>" — keep the part before the pipe (see ./CLAUDE.md).
  const company = $('.company-name').first().text().trim().split(' | ')[0]?.trim() || undefined;

  // Relative dates ("2 days ago", "a day ago"). The left column holds the posting date, so
  // it goes first — otherwise a "3 months ago" in the description could win.
  const dateRe = /((?:\d+|an?)\s+(?:hour|day|week|month)s?\s+ago|today|yesterday)/i;
  const date = ($('.details').text().match(dateRe) ?? $.root().text().match(dateRe))?.[1];

  return {
    title,
    company,
    date,
    description: extractDescription(html, DESCRIPTION_SELECTORS) ?? undefined,
  };
}

export const arcHandler: SiteHandler = {
  name: 'arc',
  requiredFields: ['company', 'description'],
  parseListPageLinks,
  parseDetailPage,
  // The dashboard renders the posting ~1.5 s after a shell reading "Loading..." or
  // the nav alone, and 31 of 42 postings were read as that shell (2026-09-23).
  waitForDetailContent: waitForStableText(['#tab-job-details']),
  // Three tabs drew HTTP 429 from its API within five postings and the page stayed
  // the shell; one at a time, 12 of 12 rendered with no 429 (2026-09-23).
  maxFetchWorkers: 1,
};
