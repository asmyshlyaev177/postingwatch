import * as cheerio from 'cheerio';
import { parseDetailPageGeneric } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

// Dice detail URLs are /job-detail/<uuid>. The search SPA renders them as
// absolute https://www.dice.com/job-detail/... anchors.
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];
  $('a[href*="/job-detail/"]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://www.dice.com');
      if (!/(^|\.)dice\.com$/.test(u.hostname)) return;
      if (!/^\/job-detail\/[0-9a-f-]{8,}\/?$/i.test(u.pathname)) return;
      const clean = `${u.origin}${u.pathname.replace(/\/$/, '')}`;
      if (!seen.has(clean)) {
        seen.add(clean);
        urls.push(clean);
      }
    } catch {
      /* ignore */
    }
  });
  return urls;
}

// JSON-LD only: Dice's header badge reads "Full TimeOn-site" even on remote
// listings, and the isRemote classifier over-trusts it. See CLAUDE.md.
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  return parseDetailPageGeneric(html);
}

// No parseWorkTypes: the header's "On-site" badge shows on remote postings too.
export const diceHandler: SiteHandler = {
  name: 'dice',
  requiredFields: ['company', 'posted', 'description'],
  parseListPageLinks,
  parseDetailPage,
  parseLocation: parseLocationGeneric,
};
