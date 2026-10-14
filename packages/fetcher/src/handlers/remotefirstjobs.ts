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

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    description: extractDescription(html, ['article.prose', 'article']) ?? undefined,
  };
}

export const remotefirstjobsHandler: SiteHandler = {
  name: 'remotefirstjobs',
  requiredFields: ['company', 'posted', 'description', 'location'],
  applyFilters,
  parseListPageLinks,
  parseDetailPage,
  parseLocation: parseLocationGeneric,
};
