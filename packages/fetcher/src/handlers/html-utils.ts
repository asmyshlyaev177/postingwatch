import type { CheerioAPI } from 'cheerio';

/** Remove noise nodes that pollute text extraction. */
export function stripNoise($: CheerioAPI): void {
  $('script, style, noscript, svg').remove();
}
