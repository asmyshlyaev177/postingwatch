import type { CheerioAPI } from 'cheerio';

/** Remove noise nodes that pollute text extraction. */
export function stripNoise($: CheerioAPI): void {
  $('script, style, noscript, svg').remove();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isJobPostingType = (type: unknown): boolean =>
  type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'));

/** A JSON-LD block's items: an array, a `@graph`, or the one object. */
function ldItems(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw) && Array.isArray(raw['@graph'])) return raw['@graph'];
  // finn.no nests each block one level down under this key (every posting, 2026-10-24).
  if (isRecord(raw) && isRecord(raw['script:ld+json'])) return [raw['script:ld+json']];
  return [raw];
}

/** The schema.org JobPosting objects in the page's JSON-LD, in page order; malformed blocks are skipped. */
export function readJobPostingsLd($: CheerioAPI): Record<string, unknown>[] {
  return $('script[type="application/ld+json"]')
    .toArray()
    .flatMap((el) => {
      try {
        // Characters below a space (raw tabs, line breaks) are invalid in JSON strings and net-empregos
        // writes them in 19 of 22 postings (2026-10-24); as spaces they change nothing in a valid block.
        const body = ($(el).html() ?? '').replace(/[^ -\uffff]+/g, ' ');
        return ldItems(JSON.parse(body)).filter(
          (item): item is Record<string, unknown> =>
            isRecord(item) && isJobPostingType(item['@type']),
        );
      } catch {
        return [];
      }
    });
}

/** `new URL` that answers null for a malformed href instead of throwing, for link loops. */
export function parseUrl(href: string, base?: string): URL | null {
  try {
    return new URL(href, base);
  } catch {
    return null;
  }
}
