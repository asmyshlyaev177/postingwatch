import * as cheerio from 'cheerio';
import { log } from '@postingwatch/core/debug';
import { markdownOf, parseDetailPageGeneric } from './detail-page.js';
import type { SiteHandler, ExtractContext } from './types.js';

const JOB_ROW_SELECTOR = 'tr[data-url]';
const BASE_URL = 'https://remoteok.com';

// Wait for job rows to render (they load via JS after network idle).
async function applyFilters(ctx: ExtractContext): Promise<void> {
  const ready = await ctx.waitFor(JOB_ROW_SELECTOR, 10_000);
  if (!ready) log('[remoteok] job rows did not appear', 'warn');
  await ctx.sleep(ctx.waitMs);
}

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  // Extract from data-url attributes on tr rows
  $('tr[data-url]').each((_, el) => {
    const dataUrl = $(el).attr('data-url');
    if (!dataUrl) return;
    const absolute = dataUrl.startsWith('http') ? dataUrl : `${BASE_URL}${dataUrl}`;
    if (!seen.has(absolute)) {
      seen.add(absolute);
      urls.push(absolute);
    }
  });

  return urls;
}

function parseDetailPage(
  html: string,
  url?: string,
): { title?: string; company?: string; date?: string; description?: string } {
  const $ = cheerio.load(html);
  $('script,style,noscript').remove();

  // On a detail page the target job row is the first tr[data-url], or find it by URL path.
  const jobPath = url ? new URL(url).pathname : '';
  const row = jobPath ? $(`tr[data-url="${jobPath}"]`) : $('tr[data-url]').first();

  const title = row.find('h2[itemprop="title"]').first().text().trim() || undefined;
  const company =
    row.find('.companyLink[itemprop="hiringOrganization"]').first().text().trim() || undefined;
  const date = row.find('time[datetime]').first().attr('datetime') || undefined;

  // There can be multiple active rows; take the first one's description.
  // Strip the company_profile header (logo, Apply/Share buttons).
  const descEl = $('tr.expand.active').first().find('.description').first();
  descEl.find('.company_profile').remove();
  const description = markdownOf(descEl) || undefined;

  return { title, company, date: date ?? parseDetailPageGeneric(html).date, description };
}

export const remoteokHandler: SiteHandler = {
  name: 'remoteok',
  applyFilters,
  parseListPageLinks,
  parseDetailPage,
};
