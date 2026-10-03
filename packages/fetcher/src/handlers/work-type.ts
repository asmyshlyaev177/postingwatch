import * as cheerio from 'cheerio';
import { stripNoise } from './html-utils.js';
import type { WorkType } from '@jobbot/core/types';

const DESC_HEADING_RE =
  /\b(about the (?:job|role|position)|job description|responsibilities|what you.?ll? do|requirements|qualifications)\b/i;

/**
 * Only ever CONFIRMS remote: schema.org defines TELECOMMUTE and nothing else,
 * so anything without it is null rather than a guess.
 */
export function parseWorkTypeJsonLd(html: string): WorkType | null {
  if (!html) return null;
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

  return remote ? 'remote' : null;
}

/**
 * For boards with no work-type field, where employers type "Remote" or "Hybrid"
 * into the location. A plain place, or both words, says nothing.
 */
export function workTypeFromLocationText(location: string | null): WorkType | null {
  if (!location) return null;
  const remote = /\bremote\b/i.test(location);
  const hybrid = /\bhybrid\b/i.test(location);
  if (remote === hybrid) return null;
  return remote ? 'remote' : 'hybrid';
}

/** YC's location names Remote or Hybrid when offered, so any other place is the office. */
export function workTypeOfYcLocation(location: string | null | undefined): WorkType | null {
  if (!location) return null;
  if (/remote/i.test(location)) return 'remote';
  if (/hybrid/i.test(location)) return 'hybrid';
  return 'on-site';
}

/**
 * Text scan, scoped to before the description body. Weakest rung of the ladder
 * in CLAUDE.md — prefer a badge selector or parseWorkTypeJsonLd.
 */
export function parseWorkTypeGeneric(html: string): WorkType | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);

  const full = $.root().text().replace(/\s+/g, ' ');

  // Scope to before the description body; fall back to first 2000 chars.
  const descIdx = full.search(DESC_HEADING_RE);
  const header = (descIdx > 200 ? full.slice(0, descIdx) : full).slice(0, 2000);

  // Re-insert spaces at camelCase boundaries — SPAs often strip whitespace between
  // adjacent elements ("RemoteFull-time" → "Remote Full-time").
  const text = header.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

  if (/\bremote\b/.test(text)) return 'remote';
  if (/\bhybrid\b/.test(text)) return 'hybrid';
  if (/\bon[\s-]?site\b/.test(text)) return 'on-site';

  return null;
}
