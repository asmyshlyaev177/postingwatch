import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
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

// A posting's page (/s/<id>) lists jobs, the linked one first, each a header (title, company,
// place, a "Remote" badge, date); the linked one's text sits apart in .ItemDescription.
const postingHeader = (html: string) => cheerio.load(html)('.ItemHeader').first();

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const header = postingHeader(html);
  const headerText = (selector: string) => header.find(selector).first().text().trim() || undefined;
  return {
    title: headerText('h1'),
    company: headerText('h2'),
    date: headerText('.ItemDate') ?? parseDetailPageGeneric(html).date,
    description: extractDescription(html, ['.ItemDescription']) ?? undefined,
  };
}

function parseLocation(html: string): string | null {
  const address = postingHeader(html).find('.address').text().trim();
  // "---" is the board's placeholder for a posting with no place.
  return address && address !== '---' ? address : null;
}

// Every header carries the same building icon, so only the badge tells: no badge is unknown.
const parseWorkTypes = (html: string): WorkType[] =>
  /\bremote\b/i.test(postingHeader(html).find('.attrs').text()) ? ['remote'] : [];

export const whoishiringHandler: SiteHandler = {
  name: 'whoishiring',
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
};
