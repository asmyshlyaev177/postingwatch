import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { parseWorkTypesGeneric } from './work-type.js';
import type { SiteHandler } from './types.js';

// Job URLs: /s/<alphanumeric-id>  e.g. /s/gr7766302, /s/sr744000106817451
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://whoishiring.io');
      if (u.hostname !== 'whoishiring.io') return;
      if (!/^\/s\/[a-z0-9]{4,}$/i.test(u.pathname)) return;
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

// Detail pages (/s/<id>) list jobs with the linked one first, so the first
// div.ItemDate ("Just Now", "3 days ago") belongs to the current job.
function parseDetailPage(html: string): { date?: string; description?: string } {
  const $ = cheerio.load(html);
  const txt = $('.ItemDate').first().text().trim();
  const date = txt ? txt : parseDetailPageGeneric(html).date;
  return {
    date,
    description: extractDescription(html, ['.ItemBody', 'article']) ?? undefined,
  };
}

export const whoishiringHandler: SiteHandler = {
  name: 'whoishiring',
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: parseWorkTypesGeneric,
  parseLocation: parseLocationGeneric,
};
