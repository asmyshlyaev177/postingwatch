import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import type { SiteHandler } from './types.js';

// No parseLocation, and title/description/company all have DOM fallbacks
// because the JSON-LD can fall past the extraction size cap. See CLAUDE.md.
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

export const leverHandler: SiteHandler = {
  parseDetailPage,
};
