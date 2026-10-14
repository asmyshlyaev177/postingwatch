import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { normalizeWorkType } from '../ats/providers.js';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseWorkTypesJsonLd } from './work-type.js';
import { parseLocationGeneric } from './location.js';
import { DETAIL_SOURCE, type SiteHandler } from './types.js';

// Polish/CEE board (Angular, server-rendered). Localized variants (/pl/job/…)
// are one posting, so all of them normalize to /job/<slug> and dedup together.
const DETAIL_PATH_RE = /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/job\/[^/]+$/;

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    try {
      const u = new URL($(el).attr('href') ?? '', 'https://nofluffjobs.com');
      if (!u.hostname.endsWith('nofluffjobs.com')) return;
      const pathname = u.pathname.replace(/\/$/, '');
      if (!DETAIL_PATH_RE.test(pathname)) return;
      const slug = pathname.slice(pathname.indexOf('/job/'));
      const absolute = `https://nofluffjobs.com${slug}`;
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
    // The JSON-LD description carries only the first of four sections;
    // common-posting-content-wrapper holds them all. See CLAUDE.md.
    description:
      extractDescription(html, ['common-posting-content-wrapper', 'main']) ?? generic.description,
  };
}

// The location pin reads "Hybrid" on a hybrid offer, which the JSON-LD leaves
// unmarked; TELECOMMUTE marks remote ones only.
function parseWorkTypes(html: string): WorkType[] {
  const pin = cheerio.load(html)('[data-cy="location_pin"] > span').first().text().trim();
  const type = normalizeWorkType(pin);
  return type ? [type] : parseWorkTypesJsonLd(html);
}

export const nofluffjobsHandler: SiteHandler = {
  name: 'nofluffjobs',
  requiredFields: ['company', 'posted', 'description', 'location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation: parseLocationGeneric,
  detailSource: { kind: DETAIL_SOURCE.http },
};
