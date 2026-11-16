import * as cheerio from 'cheerio';
import { log } from '@postingwatch/core/debug';
import { parseLocationGeneric } from './location.js';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import type { SiteHandler, ExtractContext } from './types.js';

// Individual job posting URLs follow: /companies/{company}/jobs/{slug-NNNNNN}
const JOB_LINK_SELECTOR = 'a[href*="/companies/"][href*="/jobs/"]';

// Wait for JS-rendered job listings to appear before extraction.
async function applyFilters(ctx: ExtractContext): Promise<void> {
  const ready = await ctx.waitFor(JOB_LINK_SELECTOR, 12_000);
  if (!ready) log('[remotefirstjobs] job links did not appear', 'warn');
  await ctx.sleep(ctx.waitMs);
}

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!href.includes('/companies/') || !href.includes('/jobs/')) return;
    const absolute = href.startsWith('http') ? href : `https://remotefirstjobs.com${href}`;
    if (!seen.has(absolute)) {
      seen.add(absolute);
      urls.push(absolute);
    }
  });

  return urls;
}

// Since 2026-11-14 most posting pages are noindex and ship no JobPosting JSON-LD (13 of 14
// read 2026-11-16); the header still shows the date and the company card.
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  const $ = cheerio.load(html);
  const card = $('aside a[href^="/companies/"] h2').first().text().replace(/\s+/g, ' ').trim();
  return {
    ...generic,
    company: generic.company ?? (card || undefined),
    date: generic.date ?? $('time[itemprop="datePublished"]').attr('datetime'),
    description: extractDescription(html, ['article.prose', 'article']) ?? undefined,
  };
}

// One badge per place, on pages with JSON-LD or without; the JSON-LD names only the first.
function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);
  const places = $('a[href^="/jobs/locations/"]')
    .toArray()
    .map((el) => $(el).clone().children('span').remove().end().text().trim())
    .filter(Boolean);
  return places.length > 0 ? places.join('; ') : parseLocationGeneric(html);
}

export const remotefirstjobsHandler: SiteHandler = {
  name: 'remotefirstjobs',
  // Not location: 5 of 14 postings read 2026-11-16 showed no place anywhere on the page.
  requiredFields: ['company', 'posted', 'description'],
  applyFilters,
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
};
