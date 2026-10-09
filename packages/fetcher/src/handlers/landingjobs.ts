import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseWorkTypesJsonLd } from './work-type.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

// Portuguese board. The page-1 results are server-rendered into
// #jobs-list-results (Vue SSR) and detail pages ship a JSON-LD JobPosting.

// Job pages are /at/<company>/<slug>; /at/<company> is the company profile.
const DETAIL_PATH_RE = /^\/at\/[^/]+\/[^/]+$/;

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    try {
      const u = new URL($(el).attr('href') ?? '', 'https://landing.jobs');
      if (!u.hostname.endsWith('landing.jobs')) return;
      const pathname = u.pathname.replace(/\/$/, '');
      if (!DETAIL_PATH_RE.test(pathname)) return;
      const absolute = `https://landing.jobs${pathname}`;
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
    // .lj-job-summary__content repeats per section, so a selector read gets
    // only the intro; the JSON-LD description is the whole posting.
    description:
      generic.description ?? extractDescription(html, ['.lj-job-summary', 'main']) ?? undefined,
  };
}

export const landingjobsHandler: SiteHandler = {
  name: 'landingjobs',
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: parseWorkTypesJsonLd,
  // No parseLocation — a global-remote posting lists ~250 countries and the
  // generic extractor reports whichever sorts first. See CLAUDE.md.
  detailSource: { kind: DETAIL_SOURCE.http },
};
