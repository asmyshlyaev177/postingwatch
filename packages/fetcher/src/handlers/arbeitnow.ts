import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseWorkTypesJsonLd } from './work-type.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

// Server-rendered Laravel board, German market. Detail pages ship a complete
// JSON-LD JobPosting in the raw HTML, so they fetch over plain HTTPS.

// Job pages are /jobs/companies/<company>/<slug>; /jobs/companies/<company> on
// its own is the company profile.
const DETAIL_PATH_RE = /^\/jobs\/companies\/[^/]+\/[^/]+$/;

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    try {
      const u = new URL($(el).attr('href') ?? '', 'https://www.arbeitnow.com');
      if (!u.hostname.endsWith('arbeitnow.com')) return;
      const pathname = u.pathname.replace(/\/$/, '');
      if (!DETAIL_PATH_RE.test(pathname)) return;
      const absolute = `https://www.arbeitnow.com${pathname}`;
      if (!seen.has(absolute)) {
        seen.add(absolute);
        urls.push(absolute);
      }
    } catch {
      /* ignore */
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
    description:
      extractDescription(html, ['[itemprop="description"]', '.prose']) ?? generic.description,
  };
}

export const arbeitnowHandler: SiteHandler = {
  name: 'arbeitnow',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: parseWorkTypesJsonLd,
  parseLocation: parseLocationGeneric,
  detailSource: { kind: DETAIL_SOURCE.http },
};
