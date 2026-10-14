import * as cheerio from 'cheerio';
import { stripNoise } from './html-utils.js';
import type { WorkType } from '@postingwatch/core/types';

const DESC_HEADING_RE =
  /\b(about the (?:job|role|position)|job description|responsibilities|what you.?ll? do|requirements|qualifications)\b/i;

/** One arrangement, or none, as the list a handler returns. */
export const workTypesOf = (type: WorkType | null): WorkType[] => (type ? [type] : []);

/** The parseWorkTypes hook for a board that states one arrangement per posting. */
export const singleWorkType =
  (read: (html: string) => WorkType | null) =>
  (html: string): WorkType[] =>
    workTypesOf(read(html));

/**
 * Only ever CONFIRMS remote: schema.org defines TELECOMMUTE and nothing else,
 * so anything without it is unknown rather than a guess.
 */
export function parseWorkTypesJsonLd(html: string): WorkType[] {
  if (!html) return [];
  const $ = cheerio.load(html);
  let remote = false;

  $('script[type="application/ld+json"]').each((_, el) => {
    if (remote) return false;
    try {
      const raw: unknown = JSON.parse($(el).html() ?? '');
      const rawObj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      const items: unknown[] = Array.isArray(raw)
        ? raw
        : Array.isArray(rawObj?.['@graph'])
          ? (rawObj['@graph'] as unknown[])
          : [raw];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const t = obj['@type'];
        if (t !== 'JobPosting' && !(Array.isArray(t) && (t as string[]).includes('JobPosting')))
          continue;
        const kind = obj.jobLocationType;
        const values = Array.isArray(kind) ? kind : [kind];
        if (values.some((v) => typeof v === 'string' && v.toUpperCase() === 'TELECOMMUTE')) {
          remote = true;
          return false;
        }
      }
    } catch {
      /* malformed JSON-LD — skip */
    }
  });

  return remote ? ['remote'] : [];
}

/**
 * For boards with no work-type field, where employers type "Remote" or "Hybrid"
 * into the location. "Anywhere" is remote. A plain place, or both arrangements, says nothing.
 */
export function workTypeFromLocationText(location: string | null): WorkType | null {
  if (!location) return null;
  const isRemote = /\b(?:remote|anywhere)\b/i.test(location);
  const isHybrid = /\bhybrid\b/i.test(location);
  if (isRemote === isHybrid) return null;
  return isRemote ? 'remote' : 'hybrid';
}

/**
 * YC's location names Remote or Hybrid when offered, so any other place is an office:
 * "San Francisco, CA, US / Remote (US; SG)" offers both. The ";" list is the remote entry's own.
 */
export function workTypesOfYcLocation(location: string | null | undefined): WorkType[] {
  if (!location) return [];
  const types = location
    .split(/\s*\/\s*/)
    .filter((place) => place.length > 0)
    .map((place): WorkType => {
      if (/remote/i.test(place)) return 'remote';
      if (/hybrid/i.test(place)) return 'hybrid';
      return 'on-site';
    });
  return [...new Set(types)];
}

/**
 * Text scan, scoped to before the description body. Weakest rung of the ladder
 * in CLAUDE.md — prefer a badge selector or parseWorkTypesJsonLd. One type at most.
 */
export function parseWorkTypesGeneric(html: string): WorkType[] {
  if (!html) return [];
  const $ = cheerio.load(html);
  stripNoise($);

  const full = $.root().text().replace(/\s+/g, ' ');

  // Scope to before the description body; fall back to first 2000 chars.
  const descIdx = full.search(DESC_HEADING_RE);
  const header = (descIdx > 200 ? full.slice(0, descIdx) : full).slice(0, 2000);

  // Re-insert spaces at camelCase boundaries — SPAs often strip whitespace between
  // adjacent elements ("RemoteFull-time" → "Remote Full-time").
  const text = header.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

  if (/\bremote\b/.test(text)) return ['remote'];
  if (/\bhybrid\b/.test(text)) return ['hybrid'];
  if (/\bon[\s-]?site\b/.test(text)) return ['on-site'];

  return [];
}
