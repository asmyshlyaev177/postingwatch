import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { normalizeWorkType } from '../ats/providers.js';
import { singleWorkType } from './work-type.js';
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

// Since the redesign a header chip reads "<arrangement> · <place>" ("Remote · USA");
// its siblings hold the salary, the week and awards.
function arrangementChip(html: string): { workType: WorkType; place: string } | null {
  const $ = cheerio.load(html);
  for (const el of $('section span').toArray()) {
    const [arrangement = '', ...place] = $(el).text().split(' · ');
    const workType = normalizeWorkType(arrangement);
    if (workType && place.length > 0) return { workType, place: place.join(' · ').trim() };
  }
  return null;
}

function readWorkType(html: string): WorkType | null {
  return arrangementChip(html)?.workType ?? null;
}

// Before the redesign the location sat in a sidebar block headed by a div reading
// exactly "Location", whose next sibling held "Remote" plus "Must be based in: <x>".
function parseLocation(html: string): string | null {
  if (!html) return null;
  const chip = arrangementChip(html);
  if (chip) return chip.place.slice(0, 200);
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
  name: '4dayweek',
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
