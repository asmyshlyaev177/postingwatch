import * as cheerio from 'cheerio';
import type { WorkType } from '@postingwatch/core/types';
import { normalizeWorkType } from '../ats/providers.js';
import { singleWorkType } from './work-type.js';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import { parseLocationGeneric } from './location.js';
import { config } from '@postingwatch/core/config';
import { LIST_SOURCE, type SiteHandler, type ExtractContext } from './types.js';

const PAGE_SIZE = 20;
const MAX_JOBS = 100;
// A stale page is the signal to stop, but one odd row shouldn't end the scan.
const STALE_PAGES_BEFORE_STOP = 2;

/**
 * POST /wday/cxs/<tenant>/<site>/jobs, fetched in-page to keep it same-origin.
 * `<tenant>` is the first hostname label, `<site>` the first path segment after
 * an optional locale. The site renders no link the DOM can be scraped for.
 */
const COLLECT_LINKS_JS = (stopWords: string[], maxAgeDays: number) => `(async () => {
  const segments = location.pathname.split('/').filter(Boolean);
  if (/^[a-z]{2}-[A-Z]{2}$/.test(segments[0] ?? '')) segments.shift();
  const site = segments[0];
  const tenant = location.hostname.split('.')[0];
  if (!site || !tenant) return '[]';

  const stopWords = ${JSON.stringify(stopWords)};
  const stop = stopWords.length
    ? new RegExp('\\\\b(' + stopWords.map((w) => w.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')).join('|') + ')', 'i')
    : null;

  // Mirrors postedDaysAgo below; needed here because the early exit is what
  // keeps a 19,509-opening tenant from being walked end to end.
  const ageOf = (postedOn) => {
    const text = String(postedOn ?? '').toLowerCase();
    if (text.includes('today')) return 0;
    if (text.includes('yesterday')) return 1;
    const days = text.match(/(\\d+)\\+?\\s*day/);
    if (days) return Number(days[1]);
    const weeks = text.match(/(\\d+)\\+?\\s*week/);
    if (weeks) return Number(weeks[1]) * 7;
    const months = text.match(/(\\d+)\\+?\\s*month/);
    if (months) return Number(months[1]) * 30;
    return Number.MAX_SAFE_INTEGER;
  };
  // 0 is no limit, as everywhere else maxAgeDays is read.
  const maxAge = ${maxAgeDays} || Number.MAX_SAFE_INTEGER;

  const api = location.origin + '/wday/cxs/' + tenant + '/' + site + '/jobs';
  const searchText = new URLSearchParams(location.search).get('q') ?? '';
  const hits = [];
  let stalePages = 0;

  for (let offset = 0; hits.length < ${MAX_JOBS}; offset += ${PAGE_SIZE}) {
    const res = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ appliedFacets: {}, limit: ${PAGE_SIZE}, offset, searchText }),
    });
    if (!res.ok) break;
    const data = await res.json();
    const postings = data.jobPostings ?? [];
    if (!postings.length) break;

    let fresh = 0;
    for (const p of postings) {
      if (ageOf(p.postedOn) > maxAge) continue;
      fresh++;
      if (p.externalPath && !(stop && stop.test(p.title ?? ''))) {
        hits.push({
          url: location.origin + '/en-US/' + site + p.externalPath,
          postedOn: p.postedOn ?? '',
        });
      }
    }
    stalePages = fresh ? 0 : stalePages + 1;
    if (stalePages >= ${STALE_PAGES_BEFORE_STOP}) break;
    if (offset + ${PAGE_SIZE} >= (data.total ?? 0)) break;
  }
  return JSON.stringify(hits);
})()`;

/** The only recency a list response carries. Unparseable sorts last. */
export function postedDaysAgo(postedOn: string | undefined): number {
  const text = typeof postedOn === 'string' ? postedOn.toLowerCase() : '';
  if (text.includes('today')) return 0;
  if (text.includes('yesterday')) return 1;
  const days = text.match(/(\d+)\+?\s*day/);
  if (days) return Number(days[1]);
  const weeks = text.match(/(\d+)\+?\s*week/);
  if (weeks) return Number(weeks[1]) * 7;
  const months = text.match(/(\d+)\+?\s*month/);
  if (months) return Number(months[1]) * 30;
  return Number.MAX_SAFE_INTEGER;
}

/**
 * Takes the last `config.maxAgeDays` of postings in date order and drops stop-word
 * titles; no keyword query, for the reason in ATS-APIS.md.
 */
async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  const raw = (await ctx.evaluate(COLLECT_LINKS_JS(config.stopWords, config.maxAgeDays))) as string;
  let hits: Array<{ url?: string; postedOn?: string }>;
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    hits = Array.isArray(parsed) ? (parsed as typeof hits) : [];
  } catch {
    return [];
  }
  // Only an unfiltered search comes back date-ordered, so newest-first is
  // restored here — it decides which jobs survive the MAX_JOBS cap.
  return hits
    .filter((hit) => typeof hit?.url === 'string')
    .sort((a, b) => postedDaysAgo(a.postedOn) - postedDaysAgo(b.postedOn))
    .slice(0, MAX_JOBS)
    .map((hit) => hit.url as string);
}

// Workday prefixes the legal entity with its cost-centre code ("2100 NVIDIA
// USA"). Three or more leading digits, so "3M" and "23andMe" survive.
function cleanCompany(name: string | undefined): string | undefined {
  return name?.replace(/^\d{3,}\s+/, '').trim() || undefined;
}

/**
 * Job pages ship a complete JobPosting JSON-LD block in the server-rendered
 * HTML, so the generic parser covers title/company/date/description without
 * waiting on hydration.
 */
function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    company: cleanCompany(generic.company),
    description:
      generic.description ??
      extractDescription(html, ['[data-automation-id="jobPostingDescription"]', 'main']) ??
      undefined,
  };
}

// Absent when the employer set no remote type.
function readWorkType(html: string): WorkType | null {
  return normalizeWorkType(
    cheerio.load(html)('[data-automation-id="remoteType"] dd').first().text(),
  );
}

export const workdayHandler: SiteHandler = {
  name: 'workday',
  requiredFields: ['posted'],
  listSource: { kind: LIST_SOURCE.interactive, extract: interactiveExtract },
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  parseLocation: parseLocationGeneric,
};
