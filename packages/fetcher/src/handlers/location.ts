import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { readJobPostingsLd } from './html-utils.js';

/** JSON-LD, then selectors and meta tags. Null means unknown, which is kept. */
export function parseLocationGeneric(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);

  for (const posting of readJobPostingsLd($)) {
    // A TELECOMMUTE posting often omits jobLocation, leaving
    // applicantLocationRequirements as the country it is restricted to.
    const found =
      extractLocationString(posting.jobLocation) ??
      extractLocationString(posting.applicantLocationRequirements);
    if (found) return found;
  }

  const selectors = [
    '[itemprop="jobLocation"]',
    '[data-testid*="location" i]',
    '[class*="location" i]',
    '[aria-label*="location" i]',
  ];
  for (const sel of selectors) {
    const text = $(sel).first().text().trim();
    if (text) return text.slice(0, 200);
  }

  return null;
}

function extractLocationString(loc: unknown): string | null {
  if (!loc) return null;
  if (typeof loc === 'string') return loc;
  if (Array.isArray(loc)) {
    for (const v of loc) {
      const s = extractLocationString(v);
      if (s) return s;
    }
    return null;
  }
  if (typeof loc === 'object') {
    const obj = loc as Record<string, unknown>;
    const addr = obj.address;
    if (addr && typeof addr === 'object') {
      const a = addr as Record<string, unknown>;
      const parts = [a.addressLocality, a.addressRegion, a.addressCountry]
        .map((v) => (typeof v === 'string' ? v : null))
        .filter((v): v is string => !!v);
      if (parts.length > 0) return parts.join(', ');
    }
    if (typeof obj.name === 'string') return obj.name;
  }
  return null;
}

/** The country a remote posting is open to (`applicantLocationRequirements`), else null. */
export function parseApplicantCountry(html: string): string | null {
  for (const posting of readJobPostingsLd(cheerio.load(html))) {
    const area = posting.applicantLocationRequirements as { name?: unknown } | undefined;
    if (typeof area?.name !== 'string' || !area.name) continue;
    // Totaljobs writes "gb"; the gazetteer reads an alpha-2 code in upper case only.
    return /^[a-z]{2}$/.test(area.name) ? area.name.toUpperCase() : area.name;
  }
  return null;
}

// A remote posting's JSON-LD address is the employer's seat; the country it hires in is the place.
export function parseLocationFor(html: string, workTypes: readonly WorkType[]): string | null {
  if (workTypes.includes('remote'))
    return parseApplicantCountry(html) ?? parseLocationGeneric(html);
  return parseLocationGeneric(html);
}
