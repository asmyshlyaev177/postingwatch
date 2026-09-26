import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, extractDescriptionSections } from './detail-page.js';
import { stripNoise } from './html-utils.js';
import type { ExtractContext, SiteHandler } from './types.js';
import type { WorkType } from '@jobbot/core/types';

// The /companies directory is a logged-in SPA with infinite scroll, all filters
// in the URL. Each loaded row links its openings as /jobs/<numeric-id>.

// Scroll the directory until the job count stops growing so parseListPageLinks
// sees every loaded opening. Filters themselves are URL-encoded — no DOM input.
async function applyFilters(ctx: ExtractContext): Promise<void> {
  const countExpr =
    `Array.from(document.querySelectorAll('a[href]'))` +
    `.filter(a => /\\/jobs\\/\\d+(?:[/?#]|$)/.test(a.getAttribute('href') || '')).length`;
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < 40; i++) {
    const count = Number(await ctx.evaluate(countExpr)) || 0;
    stable = count === prev ? stable + 1 : 0;
    // Two consecutive equal reads = list settled (guards against a slow load).
    if (count > 0 && stable >= 2) break;
    prev = count;
    await ctx.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)');
    await ctx.sleep(Math.max(ctx.waitMs, 1200));
  }
}

// Job URLs: absolute https://www.workatastartup.com/jobs/<digits>.
// Excludes /jobs/l/<slug> role landing links and /companies/<slug>.
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    try {
      const u = new URL(href, 'https://www.workatastartup.com');
      if (u.hostname !== 'www.workatastartup.com') return;
      if (!/^\/jobs\/\d+$/.test(u.pathname)) return;
      const clean = `https://www.workatastartup.com${u.pathname}`;
      if (!seen.has(clean)) {
        seen.add(clean);
        urls.push(clean);
      }
    } catch {
      /* ignore malformed hrefs */
    }
  });

  return urls;
}

// Header chips sit in a flex-wrap row after the <h1>: location/remote first,
// then commitment, visa, experience.
function headerChips($: cheerio.CheerioAPI): string[] {
  const h1 = $('h1').first();
  if (h1.length === 0) return [];
  return h1
    .parent()
    .find('span.inline-flex')
    .map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
    .get()
    .filter((t) => t.length > 0);
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const generic = parseDetailPageGeneric(html);
  // No JSON-LD here, so the title comes off og:title / <title>, which reads
  // "<Role> at <Company> | Y Combinator's Work at a Startup".
  const ogTitle =
    $('meta[property="og:title"]').attr('content')?.trim() ||
    $('title').first().text().trim() ||
    '';
  const title = ogTitle.split(' | ')[0]?.trim() || undefined;
  // companyFromTitle can't get this (the title joins with " at ", not " | ")
  // and the cross-listing dedup needs it. See CLAUDE.md.
  const company =
    $('h1 a[href^="/companies/"]').first().text().replace(/\s+/g, ' ').trim() || undefined;
  // The first .prose alone is the company blurb; the chips go in front because
  // "US citizen/visa only" renders there and nowhere in the prose (see CLAUDE.md).
  const body = extractDescriptionSections(html, ['.prose']);
  const description = body
    ? [headerChips($).join(' · '), body].filter(Boolean).join('\n\n')
    : undefined;
  return {
    title: title || generic.title,
    company,
    date: generic.date,
    description,
  };
}

function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  const loc = headerChips($)[0];
  return loc ? loc.slice(0, 200) : null;
}

function parseWorkType(html: string): WorkType | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  const loc = headerChips($)[0];
  if (!loc) return null;
  if (/remote/i.test(loc)) return 'remote';
  if (/hybrid/i.test(loc)) return 'hybrid';
  return 'on-site';
}

export const workatastartupHandler: SiteHandler = {
  applyFilters,
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
  parseWorkType,
  // The location chip always renders; a missing one means the page didn't load.
  workTypeSkipUnknown: true,
};
