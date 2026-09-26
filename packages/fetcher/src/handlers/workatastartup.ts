import * as cheerio from 'cheerio';
import { parseDetailPageGeneric, descriptionMarkdown } from './detail-page.js';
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

// A lapsed login sends the directory home, whose featured jobs read as a healthy
// list page; nothing noticed for days (see CLAUDE.md).
function isAuthRedirect(currentUrl: string, requestedUrl: string): boolean {
  try {
    return new URL(currentUrl).pathname !== new URL(requestedUrl).pathname;
  } catch {
    return false;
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

type JsonObject = Record<string, unknown>;

const asObject = (value: unknown): JsonObject | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined;

const textAt = (obj: JsonObject | undefined, key: string): string | undefined => {
  const value = obj?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

const isText = (value: string | undefined): value is string => value !== undefined;

interface Posting {
  company?: string;
  location?: string;
  // Location, commitment, visa, experience. "US citizen/visa only" is stated
  // here and nowhere in the prose.
  header: string[];
  // Company blurb, role, stack. The blurb alone let three non-engineering roles
  // pass (2026-09-22); the page no longer renders the stack, the props still do.
  sectionsHtml: string[];
}

// Props, not markup: the 2026-09-25 redesign kept the Inertia props in the
// root's data-page and broke every selector the handler had (see CLAUDE.md).
function readPosting(html: string): Posting | null {
  const raw = html ? cheerio.load(html)('[data-page]').first().attr('data-page') : undefined;
  if (!raw) return null;
  let page: unknown;
  try {
    page = JSON.parse(raw);
  } catch {
    return null;
  }
  const props = asObject(asObject(page)?.props);
  const job = asObject(props?.job);
  const company = asObject(props?.company);
  return {
    company: textAt(company, 'name'),
    location: textAt(job, 'location'),
    header: ['location', 'jobType', 'sponsorsVisa', 'minExperience']
      .map((key) => textAt(job, key))
      .filter(isText),
    sectionsHtml: [
      textAt(company, 'hiringDescriptionHtml'),
      textAt(job, 'descriptionHtml'),
      textAt(company, 'techDescriptionHtml'),
    ].filter(isText),
  };
}

function describePosting(posting: Posting): string | undefined {
  const body = posting.sectionsHtml.map(descriptionMarkdown).filter(Boolean).join('\n\n');
  if (!body) return undefined;
  return [posting.header.join(' · '), body].filter(Boolean).join('\n\n');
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
  const posting = readPosting(html);
  return {
    title: title || generic.title,
    // companyFromTitle can't get this (the title joins with " at ", not " | ")
    // and the cross-listing dedup needs it. See CLAUDE.md.
    company: posting?.company,
    date: generic.date,
    description: posting ? describePosting(posting) : undefined,
  };
}

function parseLocation(html: string): string | null {
  return readPosting(html)?.location?.slice(0, 200) ?? null;
}

function parseWorkType(html: string): WorkType | null {
  const location = readPosting(html)?.location;
  if (!location) return null;
  if (/remote/i.test(location)) return 'remote';
  if (/hybrid/i.test(location)) return 'hybrid';
  return 'on-site';
}

export const workatastartupHandler: SiteHandler = {
  applyFilters,
  isAuthRedirect,
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
  parseWorkType,
  // Every posting states a location; a missing one means the page didn't load.
  workTypeSkipUnknown: true,
};
