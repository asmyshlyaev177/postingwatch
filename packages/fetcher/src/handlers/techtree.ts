import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';
import type { WorkType } from '@postingwatch/core/types';
import { singleWorkType } from './work-type.js';

// Job URLs: /job/<uuid>
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://jobs.techtree.dev');
      if (u.hostname !== 'jobs.techtree.dev') return;
      if (!/^\/job\/[0-9a-f-]{36}\/?$/i.test(u.pathname)) return;
      const clean = `https://jobs.techtree.dev${u.pathname.replace(/\/$/, '')}`;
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

function parseDetailPage(html: string): { title?: string; date?: string; description?: string } {
  const $ = cheerio.load(html);
  const title = $('h1').first().text().trim() || undefined;
  const generic = parseDetailPageGeneric(html);
  return {
    title: title || generic.title,
    date: generic.date,
    description: extractDescription(html, ['.prose']) ?? undefined,
  };
}

// Header pair: <div>Work mode</div><div class="...font-semibold...">Remote</div>.
// Reading the label-paired div gives the canonical workplace.
function readWorkModeValue($: cheerio.CheerioAPI): string | null {
  let value: string | null = null;
  $('div').each((_, el) => {
    const t = $(el).text().trim();
    if (t !== 'Work mode') return;
    const next = $(el).next('div');
    const v = next.text().trim();
    if (v) {
      value = v;
      return false;
    }
    return undefined;
  });
  return value;
}

function readWorkType(html: string): WorkType | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  const v = readWorkModeValue($);
  if (!v) return null;
  const lc = v.toLowerCase();
  if (lc === 'remote') return 'remote';
  if (lc === 'hybrid') return 'hybrid';
  if (/^on[\s-]?site$/.test(lc) || lc === 'office') return 'on-site';
  return null;
}

// The generic JSON-LD parser sees nothing once scripts are stripped, so this
// reads the location off the first rendered chip. See CLAUDE.md.
function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  const fromJsonLd = parseLocationGeneric(html);
  if (fromJsonLd) return fromJsonLd;

  let workMode: string | null = null;
  let result: string | null = null;
  $('div').each((_, el) => {
    if ($(el).text().trim() === 'Work mode') {
      workMode = $(el).next('div').text().trim() || null;
      return false;
    }
    return undefined;
  });

  $('span.inline-flex').each((_, el) => {
    const t = $(el).text().replace(/\s+/g, ' ').trim();
    if (!t) return;
    // Skip the chip that repeats the work mode value.
    if (workMode && t.toLowerCase() === workMode.toLowerCase()) return;
    result = t.slice(0, 200);
    return false;
  });
  return result;
}

export const techtreeHandler: SiteHandler = {
  name: 'techtree',
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
  parseWorkTypes: singleWorkType(readWorkType),
  // The page consistently renders the Work mode label; absence is suspicious.
  workTypeSkipUnknown: true,
};
