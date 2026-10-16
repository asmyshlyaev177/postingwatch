import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

// The id alone serves the posting: a bare id and a cut-off slug each did, with no redirect.
const POSTING_PATH = /^\/jobs\/\d+(?:-[^/]+)?$/;

/** Postings on the host the list was read from: ziprecruiter.com is another app. */
function parseListPageLinks(html: string, pageUrl = 'https://www.ziprecruiter.ie'): string[] {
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

// One feed (References "490_…") can file a job title before the employer: 29 of 96
// postings on five list pages (2026-10-16) named theirs "<title> @ <Company>".
function employerOf(listed: string): string | undefined {
  const at = listed.lastIndexOf(' @ ');
  if (at === -1) return listed;
  // Nothing after it is no employer, which handler health then counts as missed.
  return listed.slice(at + 3).trim() || undefined;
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
    company: generic.company ? employerOf(generic.company) : undefined,
    // The rendered body read the JSON-LD's text word for word on 24 of 24 pages (2026-10-16).
    description: generic.description || extractDescription(html, ['.job-body']) || undefined,
  };
}

// Every page goes through the browser: Cloudflare answers a plain request with a 403 challenge.
// No parseWorkTypes: the Workplace facet files every posting under On Site, "(Remote)" titles too.
export const ziprecruiterHandler: SiteHandler = {
  name: 'ziprecruiter',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation: parseLocationGeneric,
};
