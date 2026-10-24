import * as cheerio from 'cheerio';
import { GENERIC_HANDLER } from '@postingwatch/core/types';
import { isSpecificJobUrl, normalizeJobUrl } from '@postingwatch/core/utils';
import { parseDetailPageGeneric, extractDescription, extractProseBlock } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

/**
 * Used when no site-specific handler is registered. Both methods mirror the
 * browser-side defaults, so the behaviour is testable without a browser.
 */

// isSpecificJobUrl cannot parse a relative href, so without the landed page
// every internal listing reads as zero job links.
function absolutize(href: string, pageUrl?: string): string | null {
  try {
    return new URL(href, pageUrl).href;
  } catch {
    return null;
  }
}

function parseListPageLinks(html: string, pageUrl?: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = absolutize($(el).attr('href') ?? '', pageUrl);
    if (!href || !isSpecificJobUrl(href)) return;
    const normalized = normalizeJobUrl(href);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  });

  return urls;
}

/** Mirrors the browser-side pageMetaExtractor — see browser.ts for the source. */
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const h1 = $('h1').first().text().trim() || undefined;
  const docTitle = $('title').text().trim() || undefined;
  const ogTitle = $('meta[property="og:title"]').attr('content')?.trim() || undefined;
  const title = h1 ?? docTitle ?? ogTitle;
  // For the simhash only (the gates read the page text): without it simhash falls back to
  // the noisy pageText, which drifts past the threshold on a repost.
  const generic = parseDetailPageGeneric(html);
  let date = generic.date;
  const company = generic.company;
  const description =
    generic.description ??
    extractDescription(html, ['.job-description', '.job__description', '.prose', 'article']) ??
    extractProseBlock(html) ??
    undefined;

  // 2. OpenGraph / standard meta tags
  if (!date) {
    date =
      $('meta[property="article:published_time"], meta[name="date"], meta[itemprop="datePosted"]')
        .attr('content')
        ?.trim() || undefined;
  }

  // 3. "Posted N days ago" / "Posted today" text patterns in the page body
  if (!date) {
    const match = $('body')
      .text()
      .match(
        /posted:?\s+(today|yesterday|just\s+now|\d+\s+(?:hour|day|week|month)s?\s+ago|\d{1,2}\/\d{1,2}\/\d{2,4}|\w+\s+\d{1,2},?\s+\d{4})/i,
      );
    if (match) date = match[1];
  }

  return { title, company, date, description };
}

export const genericHandler: SiteHandler = {
  name: GENERIC_HANDLER,
  parseListPageLinks,
  parseDetailPage,
  parseLocation: parseLocationGeneric,
};
