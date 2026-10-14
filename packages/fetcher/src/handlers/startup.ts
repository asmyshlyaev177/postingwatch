import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { normalizeWorkType } from '../ats/providers.js';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { waitForStableText } from './wait-content.js';
import { stripNoise } from './html-utils.js';
import type { SiteHandler } from './types.js';

// Job URLs: top-level /<slug>-<numeric-id> on startup.jobs
// Excludes single-segment nav paths like /remote-jobs, /tags, /salaries
const NAV_SEGMENTS = new Set([
  'remote-jobs',
  'part-time-jobs',
  'internships',
  'locations',
  'tags',
  'roles',
  'collections',
  'startups',
  'advertise',
  'interview-questions',
  'students',
  'salaries',
  'trends',
  'job-boards',
  'pricing',
  'bundle',
  'employers',
]);

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://startup.jobs');
      if (u.hostname !== 'startup.jobs') return;
      const segments = u.pathname.split('/').filter(Boolean);
      if (segments.length !== 1) return;
      const seg = segments[0];
      if (NAV_SEGMENTS.has(seg)) return;
      // Must end with -<digits>
      if (!/-\d{4,}$/.test(seg)) return;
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

// The chip row is the first sibling after the h1's containers, place chip or not:
// the related-jobs frame one level up lists other postings' chips (2026-10-03).
function headerChips(html: string): { places: string[]; labels: string[] } {
  const $ = cheerio.load(html);
  stripNoise($);
  let cursor = $('h1').first().parent();
  for (let i = 0; i < 4 && cursor.length > 0 && cursor.next().length === 0; i++) {
    cursor = cursor.parent();
  }
  const texts = (selector: string) =>
    cursor
      .next()
      .find(selector)
      .map((_, a) => $(a).text().trim())
      .get()
      .filter((s) => s.length > 0);
  return { places: texts('a[href^="/locations/"]'), labels: texts('a') };
}

function parseLocation(html: string): string | null {
  const { places } = headerChips(html);
  return places.length > 0 ? places.join(', ').slice(0, 200) : null;
}

// "Remote", "Hybrid" or "On-site" is a chip of its own. The employment type
// links to /remote-full-time-jobs on remote postings, so text decides, not href.
function parseWorkTypes(html: string): WorkType[] {
  const types = headerChips(html).labels.map(normalizeWorkType);
  return [...new Set(types.filter((type): type is WorkType => type !== null))];
}

function parseDetailPage(html: string): { date?: string; description?: string } {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    // `main` also covers the related-jobs frame, whose titles and timestamps
    // push simhash past its threshold from other boards' copies.
    description: extractDescription(html, ['.post__content', 'main']) ?? undefined,
  };
}

export const startupHandler: SiteHandler = {
  name: 'startup',
  requiredFields: ['company', 'posted'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes,
  parseLocation,
  // Server-rendered, but beacons and the related-jobs frame outlast the idle
  // timeout on every detail page, which marks the page half-hydrated.
  skipDetailNetworkIdle: true,
  waitForDetailContent: waitForStableText(['.post__content']),
};
