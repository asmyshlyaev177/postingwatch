import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { normalizeWorkType } from '../ats/providers.js';
import { singleWorkType } from './work-type.js';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import type { SiteHandler } from './types.js';

// Title, description and company all have DOM fallbacks because the JSON-LD can
// fall past the extraction size cap. See CLAUDE.md.
function companyFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).pathname.split('/').filter(Boolean)[0];
  } catch {
    return undefined;
  }
}

function parseDetailPage(
  html: string,
  url?: string,
): { title?: string; company?: string; date?: string; description?: string } {
  const generic = parseDetailPageGeneric(html);
  const $ = cheerio.load(html);
  return {
    ...generic,
    title: generic.title || $('.posting-headline h2').first().text().trim() || undefined,
    company: generic.company || companyFromUrl(url),
    description:
      generic.description ??
      extractDescription(html, ['.section-wrapper.page-full-width', '.content']) ??
      undefined,
  };
}

const category = (html: string, name: string): string =>
  cheerio
    .load(html)(`.posting-headline .posting-categories .${name}`)
    .first()
    .text()
    .replace(/\s+/g, ' ')
    .trim();

function readWorkType(html: string): WorkType | null {
  return normalizeWorkType(category(html, 'workplaceTypes'));
}

// Some postings show "All" there; 136 of 136 store rows on 2026-10-03 named a place.
function parseLocation(html: string): string | null {
  const place = category(html, 'location');
  return place && place.toLowerCase() !== 'all' ? place : null;
}

export const leverHandler: SiteHandler = {
  name: 'lever',
  requiredFields: ['company', 'posted', 'description'],
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
