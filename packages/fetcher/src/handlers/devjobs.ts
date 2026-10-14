import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { WorkType } from '@postingwatch/core/types';
import { singleWorkType } from './work-type.js';
import type { SiteHandler } from './types.js';

// Austrian board behind Vercel's bot checkpoint, so everything goes through the
// browser (see CLAUDE.md). Sidebar facts are German <dt>/<dd> pairs.

// Detail pages are /job/<hex-id>. /jobs/<slug> paths are tag/city landing pages.
const DETAIL_PATH_RE = /^\/job\/[0-9a-f]{16,}$/i;

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    try {
      const u = new URL($(el).attr('href') ?? '', 'https://devjobs.at');
      if (!u.hostname.endsWith('devjobs.at')) return;
      if (!DETAIL_PATH_RE.test(u.pathname)) return;
      const absolute = `https://devjobs.at${u.pathname}`;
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

// Sidebar facts render as <dl><dt>Label</dt><dd>Value</dd></dl>. The list is
// duplicated for the mobile layout, so take the first non-empty value.
function fact(html: string, label: string): string | null {
  const $ = cheerio.load(html);
  let value: string | null = null;
  $('dt').each((_, el) => {
    if ($(el).text().trim().toLowerCase() !== label) return;
    const dd = $(el).next('dd').text().replace(/\s+/g, ' ').trim();
    if (dd) {
      value = dd;
      return false;
    }
  });
  return value;
}

// "Arbeitsmodell" lists every model offered; remote wins if present. No text
// fallback — a guess is worse than unknown here. See CLAUDE.md.
function readWorkType(html: string): WorkType | null {
  const models = fact(html, 'arbeitsmodell')?.toLowerCase();
  if (!models) return null;
  if (models.includes('remote')) return 'remote';
  if (models.includes('hybrid')) return 'hybrid';
  if (models.includes('onsite') || models.includes('on-site')) return 'on-site';
  return null;
}

function parseLocation(html: string): string | null {
  return fact(html, 'ort') ?? parseLocationGeneric(html);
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
    // Prefer JSON-LD: the rendered page interleaves the posting with the fact
    // sidebar and a "similar jobs" rail, which the LLM gates then read as body.
    description: generic.description ?? extractDescription(html, ['article', 'main']) ?? undefined,
  };
}

export const devjobsHandler: SiteHandler = {
  name: 'devjobs',
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
