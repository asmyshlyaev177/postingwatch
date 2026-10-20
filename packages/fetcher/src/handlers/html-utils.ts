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
  return [raw];
}

/** The schema.org JobPosting objects in the page's JSON-LD, in page order; malformed blocks are skipped. */
export function readJobPostingsLd($: CheerioAPI): Record<string, unknown>[] {
  return $('script[type="application/ld+json"]')
    .toArray()
    .flatMap((el) => {
      try {
        return ldItems(JSON.parse($(el).html() ?? '')).filter(
          (item): item is Record<string, unknown> =>
            isRecord(item) && isJobPostingType(item['@type']),
        );
      } catch {
        return [];
      }
    });
}
