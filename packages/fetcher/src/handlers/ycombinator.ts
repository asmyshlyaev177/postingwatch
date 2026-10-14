import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import type { WorkType } from '@postingwatch/core/types';
import { stripNoise } from './html-utils.js';
import { workTypesOfYcLocation } from './work-type.js';
import type { SiteHandler } from './types.js';

/**
 * The jobs board lists openings at /companies/<slug>/jobs/<job-slug>. HN Who's
 * Hiring links out to external sites, so it has no handler and falls back to
 * the generic extractor.
 */
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://www.ycombinator.com');
      if (!u.hostname.includes('ycombinator.com')) return;

      // Match /companies/<slug>/jobs/<job-slug>
      if (!/\/companies\/[^/]+\/jobs\/[^/]+/.test(u.pathname)) return;

      const normalized = u.href;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    } catch {
      // ignore malformed hrefs
    }
  });

  return urls;
}

// Chips sit in a flex row after h1.ycdc-section-title, "•" separators being
// spans of class mx-2. The last non-separator span is the location.
function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  const row = $('h1.ycdc-section-title').first().next();
  if (row.length === 0) return null;
  const spans = row
    .children('span')
    .filter((_, s) => !$(s).attr('class')?.includes('mx-2'))
    .map((_, s) => $(s).text().replace(/\s+/g, ' ').trim())
    .get()
    .filter((s) => s.length > 0);
  if (spans.length === 0) return null;
  return spans[spans.length - 1].slice(0, 200);
}

function parseDetailPage(html: string): { date?: string; description?: string } {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    description: extractDescription(html, ['.prose']) ?? undefined,
  };
}

// The same YC data workatastartup reads, so the same rule.
function parseWorkTypes(html: string): WorkType[] {
  return workTypesOfYcLocation(parseLocation(html));
}

export const ycombinatorHandler: SiteHandler = {
  name: 'ycombinator',
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
};
