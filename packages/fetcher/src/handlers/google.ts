import * as cheerio from 'cheerio';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { AUTO_CLEAR_TIMEOUT_MS } from '../anti-bot/challenge.js';
import { boardFromUrl } from '../ats/providers.js';
import * as api from '../client.js';
import { LIST_SOURCE, type SiteHandler, type ExtractContext } from './types.js';

/**
 * Modelled on briansjobsearch.com: one Google query per ATS domain
 * (`site:lever.co "Frontend" after:<date>`), scraping the organic result links —
 * direct ATS detail-page URLs, which their own handlers then parse.
 *
 * Google rather than Brave for the exact `after:` operator. Runs on a separate
 * throwaway profile — automated queries can flag the account, not just the IP.
 */

// Curated from briansjobsearch.com, plus path wildcards catching self-hosted
// career pages. One search per entry.
const SITE_TARGETS = [
  'lever.co',
  'greenhouse.io',
  'ashbyhq.com',
  'workable.com',
  'smartrecruiters.com',
  'recruitee.com',
  'jobvite.com',
  'breezy.hr',
  'icims.com',
  'myworkdayjobs.com',
  'workforcenow.adp.com',
  'myjobs.adp.com',
  'rippling.com',
  'rippling-ats.com',
  'careers.*',
  '*/careers/*',
  '*/career/*',
  '*/jobs/*',
  '*/opportunities/*',
  '*/openings/*',
  '*/join-us/*',
];

/** Each keyword quoted; several are OR'd in a group, or all required when the match says so. */
function keywordExpr(): string {
  const quoted = config.googleSearchKeywords.map((k) => `"${k}"`);
  if (quoted.length <= 1) return quoted[0] ?? '';
  return config.googleSearchMatch === 'all' ? quoted.join(' ') : `(${quoted.join(' OR ')})`;
}
// Result pages fetched per board (start=0,10,20). Google returns ~10/page.
const SEARCH_PAGES = 3;
const RESULTS_PER_PAGE = 10;

/** Jitters timings so the sweep's cadence isn't a metronome. */
function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/** Sleep a jittered duration around `baseMs` (±`spread` fraction). */
function humanPause(ctx: ExtractContext, baseMs: number, spread = 0.4): Promise<void> {
  return ctx.sleep(Math.round(baseMs * rand(1 - spread, 1 + spread)));
}

/**
 * A few jittered wheel bursts with reading pauses, ending near the bottom with
 * the next-page control in view. Avoids the "load page, instantly jump to next"
 * signature that trips Google's bot wall.
 */
async function humanReadPage(ctx: ExtractContext): Promise<void> {
  const bursts = Math.round(rand(2, 4));
  for (let i = 0; i < bursts; i++) {
    await ctx.humanScroll(Math.round(rand(300, 650)));
    await humanPause(ctx, 700, 0.5);
  }
  // A final larger scroll to bring the pagination footer fully into view.
  await ctx.humanScroll(Math.round(rand(500, 900)));
  await humanPause(ctx, 500, 0.5);
}

/** Jittered in [3, searchesPerProfile], so the switch isn't a fixed pattern. */
function nextRotationThreshold(): number {
  const max = config.searchesPerProfile;
  const min = Math.min(3, max);
  return Math.floor(rand(min, max + 1)); // integer in [min, max]
}

/** YYYY-MM-DD for `now` minus `days`, used as Google's `after:` bound. */
function afterDate(days: number, now = Date.now()): string {
  return new Date(now - days * 86_400_000).toISOString().slice(0, 10);
}

/** Build the Google search URL for one board, bounded to the last `days`. */
export function buildBoardSearchUrl(
  board: string,
  days: number,
  start = 0,
  now = Date.now(),
): string {
  const q = `site:${board} ${keywordExpr()} after:${afterDate(days, now)}`;
  const params = new URLSearchParams({ q, hl: 'en' });
  if (start > 0) params.set('start', String(start));
  return `${config.googleSearchUrl}?${params.toString()}`;
}

const GOOGLE_HOST_RE = /(^|\.)google\.[a-z.]+$/i;

// Hosts that are Google chrome / infrastructure, never job results.
const EXCLUDED_HOST_RE =
  /(^|\.)(google\.[a-z.]+|gstatic\.com|googleusercontent\.com|googleapis\.com|googleadservices\.com|youtube\.com|ytimg\.com|schema\.org|w3\.org)$/i;

/** Normalise one SERP anchor to a clean job-detail URL, or null to drop it. */
function cleanResultLink(href: string): string | null {
  let u: URL;
  try {
    // Lets relative chrome (/search?…) and /url?q= wrappers parse; an absolute
    // result link ignores the base.
    u = new URL(href, 'https://www.google.com');
  } catch {
    return null;
  }
  // Unwrap Google's /url?q=<target> redirect wrapper (some SERP layouts).
  if (GOOGLE_HOST_RE.test(u.hostname) && u.pathname === '/url') {
    const target = u.searchParams.get('q') ?? u.searchParams.get('url');
    if (!target) return null;
    try {
      u = new URL(target);
    } catch {
      return null;
    }
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (EXCLUDED_HOST_RE.test(u.hostname)) return null;
  // Drop bare-domain links (homepages, not postings).
  if (u.pathname === '/' || u.pathname === '') return null;
  u.hash = '';
  return u.toString();
}

/** Extract clean, deduped organic result links from a SERP's HTML. */
export function extractResultLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const urls: string[] = [];
  $('a[href]').each((_, el) => {
    const cleaned = cleanResultLink($(el).attr('href') ?? '');
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    urls.push(cleaned);
  });
  return urls;
}

/**
 * Since 2026-09 organic results are wrapped in `/goto?url=<blob>`, readable only
 * from the 302's Location — so the resolve happens in Node. See CLAUDE.md.
 */
const GOTO_CONCURRENCY = 4;
const GOTO_TIMEOUT_MS = 10_000;
const gotoTargets = new Map<string, string>();

function isGotoLink(href: string): boolean {
  try {
    const u = new URL(href, 'https://www.google.com');
    return GOOGLE_HOST_RE.test(u.hostname) && u.pathname === '/goto';
  } catch {
    return false;
  }
}

async function resolveGoto(href: string): Promise<string | null> {
  const cached = gotoTargets.get(href);
  if (cached !== undefined) return cached;
  let target: string | null = null;
  try {
    const res = await fetch(href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(GOTO_TIMEOUT_MS),
    });
    target = res.headers.get('location');
  } catch (err) {
    log(`[google]   goto resolve failed: ${err instanceof Error ? err.message : err}`, 'warn');
  }
  if (target) gotoTargets.set(href, target);
  return target;
}

/** Replaces each `/goto` wrapper with its redirect target; other hrefs pass through. */
async function unwrapGotoLinks(hrefs: string[]): Promise<string[]> {
  const out: string[] = [];
  const wrapped: string[] = [];
  for (const href of hrefs) {
    if (isGotoLink(href)) wrapped.push(href);
    else out.push(href);
  }
  const unique = [...new Set(wrapped)];
  for (let i = 0; i < unique.length; i += GOTO_CONCURRENCY) {
    const batch = await Promise.all(unique.slice(i, i + GOTO_CONCURRENCY).map(resolveGoto));
    out.push(...batch.filter((u): u is string => u !== null));
  }
  if (unique.length > 0 && out.length === hrefs.length - wrapped.length) {
    log(`[google]   ${unique.length} goto links, none resolved — Google may be blocking`, 'warn');
  }
  return out;
}

// SERP result anchors live inside these containers; falls back to all anchors.
const SERP_ANCHOR_JS = `(() => {
  const scope = document.querySelector('#search') || document.querySelector('#rso') || document.body;
  return Array.from(scope ? scope.querySelectorAll('a[href]') : []).map((a) => a.href);
})()`;

const BLOCKED_JS = `(/\\/sorry\\//.test(location.href) || /unusual traffic|our systems have detected|not a robot/i.test(document.body ? document.body.innerText : ''))`;

/**
 * The search browser is headful, so a /sorry wall is solvable by hand rather than
 * fatal. BOT_BYPASS_MODE=off skips the wait entirely.
 */
async function waitForWallCleared(ctx: ExtractContext): Promise<boolean> {
  if (config.botBypass.mode === 'off') return false;

  // BLOCKED_JS is the verdict, not the click: the solver's true only says it clicked.
  if (await ctx.solveChallenge?.()) {
    // The first-load path's window: one solved wall took 12 s to lift, and a 2 s
    // look woke the user 7 times for walls that lifted 6-11 s later (logs, 09-21/22).
    if (await wallLifts(ctx, AUTO_CLEAR_TIMEOUT_MS)) {
      log('[google]   bot wall cleared by the solver — resuming search sweep');
      return true;
    }
    log('[google]   solver clicked but the wall held — waking the user', 'warn');
  }

  const timeoutMs = config.botBypass.manualTimeoutMs;
  log(
    `[google]   bot wall detected — waiting up to ${Math.round(timeoutMs / 1000)}s for a manual solve`,
    'warn',
  );
  // The generic handleBotChallenge path only alerts on the initial navigation,
  // so a later board's wall would otherwise wait silently and time out.
  await ctx.alertChallenge(
    `Google bot wall — solve it in the browser within ${Math.round(timeoutMs / 1000)}s`,
  );
  if (await wallLifts(ctx, timeoutMs)) {
    log('[google]   bot wall cleared — resuming search sweep');
    return true;
  }
  log('[google]   bot wall not cleared before timeout — stopping search sweep', 'warn');
  return false;
}

const WALL_POLL_MS = 1000;

/** Only an explicit `false` counts: an evaluate caught mid-navigation reads undefined. */
async function wallLifts(ctx: ExtractContext, timeoutMs: number): Promise<boolean> {
  for (let waited = 0; waited < timeoutMs; waited += WALL_POLL_MS) {
    await ctx.sleep(WALL_POLL_MS);
    if ((await ctx.evaluate(BLOCKED_JS)) === false) return true;
  }
  return false;
}

/**
 * 'blocked' means the wall outlasted the timeout and the caller should stop.
 * A manual solve re-navigates to `reassertUrl` to guarantee the right SERP.
 */
async function settleAfterNav(ctx: ExtractContext, reassertUrl: string): Promise<'ok' | 'blocked'> {
  await humanPause(ctx, ctx.waitMs);
  await ctx.waitFor('#search, #rso, form#captcha-form', 6000);
  if (await ctx.evaluate(BLOCKED_JS)) {
    if (!(await waitForWallCleared(ctx))) return 'blocked';
    await ctx.evaluate(`location.assign(${JSON.stringify(reassertUrl)})`);
    await humanPause(ctx, ctx.waitMs);
    await ctx.waitFor('#search, #rso', 6000);
    if (await ctx.evaluate(BLOCKED_JS)) return 'blocked';
  }
  return 'ok';
}

/** Collect result links from the currently loaded SERP into `found`. */
async function harvestLinks(ctx: ExtractContext, found: Set<string>): Promise<number> {
  const hrefs = await unwrapGotoLinks(
    ((await ctx.evaluate(SERP_ANCHOR_JS)) as string[] | null) ?? [],
  );
  let pageLinks = 0;
  for (const href of hrefs) {
    const cleaned = cleanResultLink(href);
    if (cleaned) {
      pageLinks++;
      found.add(cleaned);
    }
  }
  return pageLinks;
}

/**
 * Skims to the bottom first, so the request is not the load-then-jump Google
 * flags. `#pnnext` carries a referer; navigating `url` covers layouts without one.
 */
async function gotoNextPage(ctx: ExtractContext, url: string): Promise<void> {
  await humanReadPage(ctx);
  const clicked = await ctx.humanClick('#pnnext');
  if (!clicked) await ctx.evaluate(`location.assign(${JSON.stringify(url)})`);
}

/**
 * A result naming a board [src/ats/](../ats/) does not hold is the only route to
 * that employer's postings — see ../ats/CLAUDE.md for why the link is still fetched.
 */
function atsBoardsIn(urls: string[]): Array<{ provider: string; token: string }> {
  return urls.map(boardFromUrl).filter((b): b is { provider: string; token: string } => b !== null);
}

async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  gotoTargets.clear();
  const found = new Set<string>();
  const days = config.maxAgeDays;
  let registered = 0;
  // The scraper dedups across boards, so overlapping the next sweep is safe.
  const flushBoard = async (boardLinks: Set<string>) => {
    if (boardLinks.size === 0) return;
    const links = [...boardLinks];
    const boards = atsBoardsIn(links);
    if (boards.length > 0) registered += (await api.registerBoards(boards)).added;
    for (const u of links) found.add(u);
    ctx.emitLinks?.(links);
  };
  // Caps a profile's queries so none looks like it is hammering Google. No-op
  // without a pool (ctx.rotateSearchProfile undefined).
  let searchesOnProfile = 0;
  let rotateThreshold = nextRotationThreshold();
  for (let i = 0; i < SITE_TARGETS.length; i++) {
    const board = SITE_TARGETS[i];
    const boardLinks = new Set<string>();
    const page0 = buildBoardSearchUrl(board, days);
    await ctx.evaluate(`location.assign(${JSON.stringify(page0)})`);
    if ((await settleAfterNav(ctx, page0)) === 'blocked') {
      await flushBoard(boardLinks);
      return [...found];
    }

    // Page 0, then paginate via the Next link for the remaining pages.
    let page = 0;
    while (true) {
      const count = await harvestLinks(ctx, boardLinks);
      // No results on this page → deeper pages are empty too; move to next board.
      if (count === 0 || ++page >= SEARCH_PAGES) break;
      const pageUrl = buildBoardSearchUrl(board, days, page * RESULTS_PER_PAGE);
      await gotoNextPage(ctx, pageUrl);
      if ((await settleAfterNav(ctx, pageUrl)) === 'blocked') {
        await flushBoard(boardLinks);
        return [...found];
      }
    }
    await flushBoard(boardLinks);
    // Pause between boards so consecutive queries aren't machine-gun-fast.
    await humanPause(ctx, 2500, 0.5);

    // Never after the final board — that profile would go unused this run.
    searchesOnProfile++;
    const moreBoards = i < SITE_TARGETS.length - 1;
    if (ctx.rotateSearchProfile && moreBoards && searchesOnProfile >= rotateThreshold) {
      try {
        await ctx.rotateSearchProfile();
      } catch (err) {
        // A failed relaunch leaves a dead connection; keep what we have.
        log(
          `[google]   profile rotation failed: ${err instanceof Error ? err.message : err} — stopping sweep`,
          'warn',
        );
        return [...found];
      }
      searchesOnProfile = 0;
      rotateThreshold = nextRotationThreshold();
    }
  }
  log(
    `[google]   collected ${found.size} result links across ${SITE_TARGETS.length} boards ` +
      `(${registered} new ATS boards registered)`,
  );
  return [...found];
}

export const googleHandler: SiteHandler = {
  name: 'google',
  // Lands on the first board's first page; the extractor sweeps the rest, streamed
  // board by board so main-browser detail fetching overlaps the remaining sweep.
  resolveUrl: () => buildBoardSearchUrl(SITE_TARGETS[0], config.maxAgeDays),
  listSource: { kind: LIST_SOURCE.interactive, extract: interactiveExtract, isStreaming: true },
  // The throwaway-profile browser, never the user's Google login. CLAUDE.md
  // covers why `humanInput` is deliberately absent here.
  useSearchBrowser: true,
  // Results span many ATS boards — fetch each detail page with its own handler.
  perDomainDetailFetch: true,
  // SERP snippets trip the phrase heuristics; the auth-redirect and /sorry
  // checks still apply.
  skipTextBlockCheck: true,
  // One page at a time — keeps the aggregate detail load gentle across boards.
  maxFetchWorkers: 1,
};
