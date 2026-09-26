import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { stripNoise } from './html-utils.js';
import type { SiteHandler } from './types.js';

const BASE = 'https://4dayweek.io';

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, BASE);
      if (!u.hostname.endsWith('4dayweek.io')) return;
      if (!/^\/job\/.+/i.test(u.pathname)) return;
      if (!seen.has(u.href)) {
        seen.add(u.href);
        urls.push(u.href);
      }
    } catch {
      /* ignore */
    }
  });

  return urls;
}

// The location sits in a sidebar block headed by a div reading exactly
// "Location", whose next sibling holds "Remote" plus "Must be based in: <x>".
function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  let result: string | null = null;
  $('div').each((_, el) => {
    if ($(el).text().trim() !== 'Location') return;
    const block = $(el).next();
    if (block.length === 0) return;
    // Rows are `.flex` children of the block. Reading each row's full text
    // rather than its spans avoids picking up "Must be based in:" twice.
    const rows = block.find('div.flex');
    const parts = rows
      .map((_, r) => $(r).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter((s) => s.length > 0);
    if (parts.length > 0) {
      result = parts.join(', ').slice(0, 200);
      return false;
    }
  });
  return result;
}

function parseDetailPage(html: string): { date?: string; description?: string } {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    description: extractDescription(html, ['[role="tabpanel"]', 'article']) ?? undefined,
  };
}

export const fourDayWeekHandler: SiteHandler = {
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
};
