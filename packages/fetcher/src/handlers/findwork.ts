import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { singleWorkType } from './work-type.js';
import {
  extractDescription,
  extractProseBlock,
  markdownOf,
  parseDetailPageGeneric,
} from './detail-page.js';
import { stripNoise } from './html-utils.js';
import { parseLocationGeneric } from './location.js';
import type { SiteHandler } from './types.js';

// Job URLs: /<base62-id>/<slug>  e.g. /XO9G1lQ/senior-full-stack-…
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://findwork.dev');
      if (u.hostname !== 'findwork.dev') return;
      // /<6-10 char alphanumeric>/<slug>
      if (!/^\/[A-Za-z0-9]{6,10}\/[a-z0-9-]+\/?$/.test(u.pathname)) return;
      if (!seen.has(u.href)) {
        seen.add(u.href);
        urls.push(u.href);
      }
    } catch {
      /* ignore */
    }
  });

  return urls;
}

// Findwork's detail page header is "<h2>Title</h2><small>Company | Location</small>", title-cased.
// Some postings omit the pipe — in that case there's no location info.
function headerLocation(html: string): string | null {
  const $ = cheerio.load(html);
  stripNoise($);
  const small = $('h2 + small.d-block').first().text().replace(/\s+/g, ' ').trim();
  if (!small) return null;
  const idx = small.indexOf('|');
  if (idx === -1) return null;
  const loc = small.slice(idx + 1).trim();
  return loc ? loc.slice(0, 200) : null;
}

const MIN_BODY_CHARS = 200;
// Bodies run 687-1810 chars across the fixtures; the longest chrome line is 81.
const MIN_PARAGRAPH_CHARS = 120;

// The posting is bare <p> in a bootstrap grid cell — no selector to scope to,
// and extractProseBlock widens to the cell and pulls the page chrome in.
function postingParagraphs(html: string): string | null {
  const $ = cheerio.load(html);
  $('script,style,noscript').remove();
  const paragraphs = $('p')
    .toArray()
    .map((el) => $(el))
    .filter((p) => p.text().replace(/\s+/g, ' ').trim().length >= MIN_PARAGRAPH_CHARS);
  const body = paragraphs.map(markdownOf).join('\n\n');
  return body.length >= MIN_BODY_CHARS ? body : null;
}

function parseDetailPage(html: string): { date?: string; description?: string } {
  const generic = parseDetailPageGeneric(html);
  const description =
    extractDescription(html, ['article', '.description-body']) ??
    postingParagraphs(html) ??
    extractProseBlock(html) ??
    generic.description;
  return { ...generic, description };
}

// A "Remote" caption over "Yes" when the source post says remote; absent otherwise.
function readWorkType(html: string): WorkType | null {
  const $ = cheerio.load(html);
  const caption = $('p.caption')
    .filter((_, p) => $(p).text().trim() === 'Remote')
    .first();
  return caption.next('small').text().trim() === 'Yes' ? 'remote' : null;
}

// JSON-LD keeps the source post's casing, and the company read from it is a watched field.
const parseLocation = (html: string): string | null =>
  html ? (parseLocationGeneric(html) ?? headerLocation(html)) : null;

export const findworkHandler: SiteHandler = {
  name: 'findwork',
  requiredFields: ['company', 'posted', 'description'],
  // Only the postings copied from HN and Berlin Startup Jobs carry one; WeWorkRemotely's never do.
  unwatchedFields: ['location'],
  parseListPageLinks,
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation,
};
