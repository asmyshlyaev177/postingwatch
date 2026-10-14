import * as cheerio from 'cheerio';
import { log } from '@postingwatch/core/debug';
import { markdownOf, parseDetailPageGeneric } from './detail-page.js';
import type { SiteHandler, ExtractContext } from './types.js';

// Excludes the two nav links sharing this namespace: matching them reports a
// ready listing on a category holding no jobs. See CLAUDE.md.
export const JOB_LINK_SELECTOR =
  'a[href*="/remote-jobs/"]:not([href*="find-your-plan"]):not([href*="post-a-remote-job"])';

async function applyFilters(ctx: ExtractContext): Promise<void> {
  const ready = await ctx.waitFor(JOB_LINK_SELECTOR, 10_000);
  if (!ready) log('[weworkremotely] job links did not appear', 'warn');
  await ctx.sleep(ctx.waitMs);
}

// Capture all /remote-jobs/ links regardless of whether the slug contains digits.
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!href.includes('/remote-jobs/')) return;
    // Skip meta/navigation links (post-a-job, find-your-plan, etc.)
    if (href.includes('find-your-plan') || href.includes('post-a-remote-job')) return;
    const absolute = href.startsWith('http') ? href : `https://weworkremotely.com${href}`;
    // Must have at least one path segment after /remote-jobs/
    const path = new URL(absolute).pathname;
    const slug = path.replace(/^\/remote-jobs\//, '').replace(/\/$/, '');
    if (!slug || slug.includes('/')) return;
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
  const $ = cheerio.load(html);
  $('script,style,noscript').remove();
  const descEl = $('.lis-container__job').first();
  const description = descEl.length ? markdownOf(descEl) || undefined : undefined;
  return { ...generic, description };
}

export const weworkremotelyHandler: SiteHandler = {
  name: 'weworkremotely',
  requiredFields: ['description'],
  applyFilters,
  parseListPageLinks,
  parseDetailPage,
};
