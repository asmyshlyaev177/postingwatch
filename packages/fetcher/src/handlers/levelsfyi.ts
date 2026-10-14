import * as cheerio from 'cheerio';
import { log } from '@postingwatch/core/debug';
import { extractDescription } from './detail-page.js';
import { LIST_SOURCE, type SiteHandler, type ExtractContext } from './types.js';
import type { WorkType } from '@postingwatch/core/types';
import { singleWorkType } from './work-type.js';

function filterJobUrl(href: string, base?: string): string | null {
  try {
    const u = new URL(href, base);
    if (!u.hostname.endsWith('levels.fyi')) return null;
    if (u.pathname !== '/jobs') return null;
    const jobId = u.searchParams.get('jobId');
    // base36 since 2026-09-21 ("0onkt9m5fluck"), long digit strings before it.
    // The id is opaque, so length is the only check left that rejects nav junk.
    if (!jobId || !/^[a-z0-9]{6,}$/i.test(jobId)) return null;
    return `https://www.levels.fyi/jobs?jobId=${jobId}`;
  } catch {
    return null;
  }
}

// Exported for unit tests — not included in handler so interactiveExtract's
// paginated links are used by the scraper instead.
export function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];

  $('a[href]').each((_, el) => {
    const clean = filterJobUrl($(el).attr('href') ?? '', 'https://www.levels.fyi');
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      urls.push(clean);
    }
  });

  return urls;
}

async function collectLinksFromPage(ctx: ExtractContext, seen: Set<string>): Promise<string[]> {
  const hrefs = (await ctx.evaluate(`
    Array.from(document.querySelectorAll('a[href]')).map(a => {
      try { return new URL(a.href).href; } catch { return ''; }
    }).filter(Boolean)
  `)) as string[];

  const added: string[] = [];
  for (const href of hrefs) {
    const clean = filterJobUrl(href);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      added.push(clean);
    }
  }
  return added;
}

// Click the pagination button with the given page number text. Returns false
// when the button is absent (no more pages).
async function clickPage(ctx: ExtractContext, pageNum: number): Promise<boolean> {
  const numStr = JSON.stringify(String(pageNum));
  const found = (await ctx.evaluate(`(() => {
    const btns = Array.from(document.querySelectorAll('[class*="paginationButton"] button'));
    const btn = btns.find(b => b.textContent?.trim() === ${numStr});
    if (!btn) return false;
    btn.scrollIntoView({ block: 'center' });
    return true;
  })()`)) as boolean;

  if (!found) {
    log(`[levelsfyi] pagination: page ${pageNum} button not found`);
    return false;
  }

  // Use humanClick so the CDP cursor lands on the button naturally.
  const sel = `[class*="paginationButton"] button`;
  // Find the nth button (index = pageNum - 1).
  const clicked = await ctx.humanClick(sel, pageNum - 1);
  if (!clicked) {
    await ctx.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('[class*="paginationButton"] button'));
      const btn = btns.find(b => b.textContent?.trim() === ${numStr});
      btn?.click();
    })()`);
  }

  await ctx.sleep(3000); // wait for SPA re-render
  return true;
}

const MAX_PAGE = 7;

async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  const seen = new Set<string>();
  const urls: string[] = [];

  // Page 1 is already loaded.
  const page1 = await collectLinksFromPage(ctx, seen);
  urls.push(...page1);
  log(`[levelsfyi] page 1: ${page1.length} links`);

  for (let pageNum = 2; pageNum <= MAX_PAGE; pageNum++) {
    if (!(await clickPage(ctx, pageNum))) break;
    const pageLinks = await collectLinksFromPage(ctx, seen);
    log(`[levelsfyi] page ${pageNum}: ${pageLinks.length} new links`);
    urls.push(...pageLinks);
    if (pageLinks.length === 0) break;
  }

  log(`[levelsfyi] total: ${urls.length} links`);
  return urls;
}

// "Company · date · [location ·] work-type" — location is optional.
// Shapes pinned by levelsfyi.test.ts.
function parseDetailsRow($: cheerio.CheerioAPI): string[] {
  return $('[class*="detailsRow"]')
    .first()
    .text()
    .split('·')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseDetailPage(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  const $ = cheerio.load(html);
  const title = $('[class*="jobTitleRow"] h1').first().text().trim() || undefined;
  const parts = parseDetailsRow($);
  const company = parts[0] || undefined;
  const date = parts[1] || undefined;
  const description = extractDescription(html, ['[class*="aboutContainer"]']) ?? undefined;
  return { title, company, date, description };
}

function readWorkType(html: string): WorkType | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  const parts = parseDetailsRow($);
  // Last segment is always the work type: "Fully Remote", "Hybrid", "On-site"
  const raw = (parts[parts.length - 1] ?? '').toLowerCase();
  if (raw.includes('remote')) return 'remote';
  if (raw.includes('hybrid')) return 'hybrid';
  if (raw.includes('on-site') || raw.includes('onsite') || raw.includes('office')) return 'on-site';
  return null;
}

export const levelsfyiHandler: SiteHandler = {
  name: 'levelsfyi',
  requiredFields: ['company', 'posted', 'description', 'workType'],
  // Interactive, not parseListPageLinks: the links appear through pagination.
  listSource: { kind: LIST_SOURCE.interactive, extract: interactiveExtract },
  parseDetailPage,
  parseWorkTypes: singleWorkType(readWorkType),
  networkIdleTimeoutMs: 12000,
  // levels.fyi silently drops /v1/job/<id> calls when several tabs of one
  // session request at once: one gets data, the rest get skeletons.
  maxFetchWorkers: 1,
};
