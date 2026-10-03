import * as cheerio from 'cheerio';
import { config } from '@jobbot/core/config';
import { log } from '@jobbot/core/debug';
import { resolveLocationCountries } from '@jobbot/core/location/country-resolve';
import { hasBorderlessClaim } from '@jobbot/core/location/regions';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseWorkTypesGeneric } from './work-type.js';
import type { SiteHandler } from './types.js';

// Detail pages are /jobs/{id}-{slug}; everything else (/jobs/new, ?category=,
// ?page=) is navigation. Server-rendered, with a JSON-LD JobPosting in <head>.
const DETAIL_PATH_RE = /^\/jobs\/\d+-/;

// Regions Forcepull always allows regardless of ALLOWED_LOCATIONS: globally open
// roles and broad continent/timezone bands ("Worldwide", "Americas", "Europe").
const BROAD_REGION_RE = /\b(worldwide|global|anywhere|americas?|europe(?:an)?|emea|apac)\b/i;

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') ?? '').split('?')[0].split('#')[0];
    if (!DETAIL_PATH_RE.test(href)) return;
    const absolute = href.startsWith('http') ? href : `https://forcepull.com${href}`;
    if (!seen.has(absolute)) {
      seen.add(absolute);
      urls.push(absolute);
    }
  });

  return urls;
}

// The "Location" fact (e.g. "Remote · US only", "Remote · Worldwide") carries the
// remote region. The leading "Remote ·" is dropped so it doesn't pollute matching.
function parseRegion(html: string): string | null {
  const $ = cheerio.load(html);
  let region: string | null = null;
  $('dt.fact-k').each((_, el) => {
    if ($(el).text().trim().toLowerCase() !== 'location') return;
    const dd = $(el).next('dd').text().replace(/\s+/g, ' ').trim();
    if (dd) region = dd.replace(/^remote\s*·\s*/i, '').trim();
    return false;
  });
  return region || null;
}

// Worldwide, Americas and European-timezone roles stay; anything else needs a
// region resolving to an ALLOWED_LOCATIONS country.
function regionAllowed(region: string): boolean {
  if (BROAD_REGION_RE.test(region)) return true;
  if (config.allowedLocations.length === 0) return false;

  const lc = region.toLowerCase();
  if (config.allowedLocations.some((needle) => lc.includes(needle))) return true;

  const allowedCodes = new Set(
    config.allowedLocations.flatMap((needle) => [...resolveLocationCountries(needle)]),
  );
  if (allowedCodes.size > 0) {
    for (const code of resolveLocationCountries(region)) {
      if (allowedCodes.has(code)) return true;
    }
  }
  return false;
}

const descriptionOf = (html: string): string =>
  extractDescription(html, ['.prose', 'article']) ?? '';

function shouldSkipDetail(html: string): string | null {
  const region = parseRegion(html);
  if (!region) return null; // unknown region → keep
  if (regionAllowed(region)) return null;
  // The region is a form field; a body saying "work from anywhere" is the model's to read.
  if (hasBorderlessClaim(descriptionOf(html))) return null;
  log(`[forcepull] skipping (region="${region}" not allowed)`);
  return `region=${region}`;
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
    description: descriptionOf(html) || generic.description,
  };
}

export const forcepullHandler: SiteHandler = {
  name: 'forcepull',
  requiredFields: ['company', 'posted', 'description', 'workType'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: parseWorkTypesGeneric,
  shouldSkipDetail,
};
