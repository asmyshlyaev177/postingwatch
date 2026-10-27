import path from 'node:path';
import * as cheerio from 'cheerio';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import * as fmt from '@postingwatch/core/log-formats';
import { compoundSpellings, type SearchMatch } from '@postingwatch/core/search-match';
import { AUTO_CLEAR_TIMEOUT_MS } from '../anti-bot/challenge.js';
import { boardFromUrl, PROVIDERS } from '../ats/providers.js';
import { getSearchProfileDir } from '../cdp-endpoint.js';
import * as api from '../client.js';
import { readPostingLink } from '../posting-link.js';
import { humanPause, rand } from './pace.js';
import { LIST_SOURCE, type SiteHandler, type ExtractContext } from './types.js';

/**
 * Modelled on briansjobsearch.com: Google queries per ATS domain
 * (`site:lever.co after:<date> intitle:"Frontend"`), scraping the organic result
 * links — direct ATS detail-page URLs, which their own handlers then parse.
 *
 * Google rather than Brave for the exact `after:` operator. Runs on a separate
 * throwaway profile — automated queries can flag the account, not just the IP.
 */

type TargetKind = 'vendor' | 'wildcard';
interface SiteTarget<K extends TargetKind = TargetKind> {
  site: string;
  kind: K;
}

// Only Google reaches these two: no reader in src/ats lists their boards.
const READERLESS_VENDOR_SITES = ['icims.com', 'myworkdayjobs.com'];
// The career-path wildcards that yielded; the cuts are in CLAUDE.md.
const WILDCARD_SITES = ['careers.*', '*/careers/*', '*/career/*', '*/jobs/*', '*/opportunities/*'];

/** `site:a.b` returns every host under a.b as well. */
const isUnderSite = (host: string, site: string) => host === site || host.endsWith(`.${site}`);

// site:lever.co already returns jobs.eu.lever.co, so a narrower target would page the same results again.
function broadestSites(sites: readonly string[]): string[] {
  const unique = [...new Set(sites)];
  return unique.filter(
    (site) => !unique.some((other) => other !== site && isUnderSite(site, other)),
  );
}

const SITE_TARGETS: readonly SiteTarget[] = [
  ...broadestSites([
    ...PROVIDERS.flatMap((provider) => provider.searchSites ?? []),
    ...READERLESS_VENDOR_SITES,
  ]).map((site): SiteTarget => ({ site, kind: 'vendor' })),
  ...WILDCARD_SITES.map((site): SiteTarget => ({ site, kind: 'wildcard' })),
];

/** `title`: the keyword in the result's title. `body`: anywhere on the page. */
export type SearchPass = 'title' | 'body';

// A wildcard target's body matches are listing pages ("Browse jobs"), so it gets the title pass only.
type SweepQuery =
  | { pass: 'title'; target: SiteTarget }
  | { pass: 'body'; target: SiteTarget<'vendor'> };

const isVendor = (target: SiteTarget): target is SiteTarget<'vendor'> => target.kind === 'vendor';

// Title pass first everywhere: its results are all on-keyword, and the body pass then reads them
// as repeats, so it pages only while it finds postings with a generic title.
const SWEEP_QUERIES: readonly SweepQuery[] = [
  ...SITE_TARGETS.map((target): SweepQuery => ({ pass: 'title', target })),
  ...SITE_TARGETS.filter(isVendor).map((target): SweepQuery => ({ pass: 'body', target })),
];

/** One query's terms, highest priority first; a cut to the word limit drops from the end up. */
interface QueryTerms {
  site: string;
  after: string;
  /** Each keyword's spellings, the configured one first. */
  keywords: string[][];
  exclusions: string[];
}

// Google ignores every word past the 32nd, and the after: bound must not be one of them.
const MAX_QUERY_WORDS = 32;

const wordCount = (q: string) => q.split(/\s+/).filter(Boolean).length;
const anyOf = (phrases: string[]) =>
  phrases.length > 1 ? `(${phrases.join(' OR ')})` : (phrases[0] ?? '');
const excluded = (name: string) => `-"${name}"`;

/** "any": one OR group of every spelling. "all": each keyword required, in any of its spellings. */
function renderQuery(terms: QueryTerms, pass: SearchPass, match: SearchMatch): string {
  const phrase = (spelling: string) =>
    pass === 'title' ? `intitle:"${spelling}"` : `"${spelling}"`;
  const groups = terms.keywords.map((spellings) => spellings.map(phrase));
  const keywords = match === 'any' ? anyOf(groups.flat()) : groups.map(anyOf).join(' ');
  return [`site:${terms.site}`, `after:${terms.after}`, keywords, ...terms.exclusions.map(excluded)]
    .filter(Boolean)
    .join(' ');
}

/** The terms without their lowest-priority one: the last exclusion, else the last spaced spelling. */
function withoutLowest(terms: QueryTerms): { terms: QueryTerms; dropped: string } | null {
  const lastExclusion = terms.exclusions.at(-1);
  if (lastExclusion !== undefined) {
    return {
      terms: { ...terms, exclusions: terms.exclusions.slice(0, -1) },
      dropped: excluded(lastExclusion),
    };
  }
  const i = terms.keywords.findLastIndex((spellings) => spellings.length > 1);
  if (i < 0) return null;
  const keywords = terms.keywords.map((spellings, j) =>
    j === i ? spellings.slice(0, -1) : spellings,
  );
  return { terms: { ...terms, keywords }, dropped: `"${terms.keywords[i].at(-1)}"` };
}

interface FittedQuery {
  q: string;
  /** What the cut to the word limit left out, as the query would have spelled it. */
  dropped: string[];
}

function fitQuery(terms: QueryTerms, pass: SearchPass, match: SearchMatch): FittedQuery {
  const dropped: string[] = [];
  let kept = terms;
  while (wordCount(renderQuery(kept, pass, match)) > MAX_QUERY_WORDS) {
    const cut = withoutLowest(kept);
    if (!cut) break;
    kept = cut.terms;
    dropped.push(cut.dropped);
  }
  return { q: renderQuery(kept, pass, match), dropped };
}

/** YYYY-MM-DD for `now` minus `days`, used as Google's `after:` bound. */
function afterDate(days: number, now = Date.now()): string {
  return new Date(now - days * 86_400_000).toISOString().slice(0, 10);
}

function queryFor(site: string, pass: SearchPass, days: number, now = Date.now()): FittedQuery {
  const terms: QueryTerms = {
    site,
    after: afterDate(days, now),
    keywords: config.googleSearchKeywords.map(compoundSpellings),
    exclusions: config.googleExcludedCompanies,
  };
  return fitQuery(terms, pass, config.googleSearchMatch);
}

/** The Google search URL for one target and pass, bounded to the last `days`. */
export function buildBoardSearchUrl(
  site: string,
  pass: SearchPass,
  days: number,
  start = 0,
  now = Date.now(),
): string {
  // From 2026-10-27 the default All tab ignored site:/intitle: and answered after: with "did not
  // match"; the Web tab (udm=14) honours them, and filter=0 stops it folding fresh postings away.
  const params = new URLSearchParams({
    q: queryFor(site, pass, days, now).q,
    hl: 'en',
    udm: '14',
    filter: '0',
  });
  if (start > 0) params.set('start', String(start));
  return `${config.googleSearchUrl}?${params.toString()}`;
}

/** One warning per sweep, naming every term any of its queries lost to the word limit. */
function warnOfTrimmedQueries(days: number): void {
  const dropped = new Set(
    SWEEP_QUERIES.flatMap((query) => queryFor(query.target.site, query.pass, days).dropped),
  );
  if (dropped.size > 0) fmt.googleQueryTrimmed.log({ dropped: [...dropped] });
}

// Google serves ten results a page; `num=100` stopped working (checked 2026-10-23).
const RESULTS_PER_PAGE = 10;
// 2026-10-23 live sweep: page 1 of every established ATS target was all known, so one known page says nothing of the next.
const MAX_KNOWN_PAGES_IN_A_ROW = 2;
// 2026-10-23: one profile answered every query "did not match any documents"; two in a row is rarely chance.
const SOFT_BLOCK_STREAK = 2;
// 2026-10-23: two targets were still 80-100% new at page 9, the previous cap.
const MAX_PAGES = 15;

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
 * from the 302's Location, which the search tab requests itself. See CLAUDE.md.
 */
const GOTO_CONCURRENCY = 4;
const gotoTargets = new Map<string, string>();

// GOOGLE_SEARCH_URL's own origin counts too, so the e2e search page can wrap its results the same way.
function isGotoLink(href: string): boolean {
  try {
    const u = new URL(href, 'https://www.google.com');
    const isSearchHost =
      GOOGLE_HOST_RE.test(u.hostname) || u.origin === new URL(config.googleSearchUrl).origin;
    return isSearchHost && u.pathname === '/goto';
  } catch {
    return false;
  }
}

async function resolveGoto(ctx: ExtractContext, href: string): Promise<string | null> {
  const cached = gotoTargets.get(href);
  if (cached !== undefined) return cached;
  let target: string | null = null;
  try {
    target = await ctx.readRedirect(href);
  } catch (err) {
    log(`[google]   goto resolve failed: ${err instanceof Error ? err.message : err}`, 'warn');
  }
  if (target) gotoTargets.set(href, target);
  return target;
}

/** Replaces each `/goto` wrapper with its redirect target; other hrefs pass through. */
async function unwrapGotoLinks(ctx: ExtractContext, hrefs: string[]): Promise<string[]> {
  const out: string[] = [];
  const wrapped: string[] = [];
  for (const href of hrefs) {
    if (isGotoLink(href)) wrapped.push(href);
    else out.push(href);
  }
  const unique = [...new Set(wrapped)];
  for (let i = 0; i < unique.length; i += GOTO_CONCURRENCY) {
    const batch = await Promise.all(
      unique.slice(i, i + GOTO_CONCURRENCY).map((href) => resolveGoto(ctx, href)),
    );
    out.push(...batch.filter((u): u is string => u !== null));
  }
  if (unique.length > 0 && out.length === hrefs.length - wrapped.length) {
    log(`[google]   ${unique.length} goto links, none resolved — Google may be blocking`, 'warn');
  }
  return out;
}

// Each result's title link only: its other anchors (Read more, sitelinks) are each one more /goto
// request to Google, 24-44 a page against 10 titles (live SERP, 2026-10-28).
const SERP_ANCHOR_JS = `(() => {
  const scope = document.querySelector('#search') || document.querySelector('#rso') || document.body;
  return Array.from(scope ? scope.querySelectorAll('a[href]:has(h3)') : []).map((a) => a.href);
})()`;

const BLOCKED_JS = `(/\\/sorry\\//.test(location.href) || /unusual traffic|our systems have detected|not a robot/i.test(document.body ? document.body.innerText : ''))`;

/**
 * The search browser is headful, so a /sorry wall is solvable by hand rather than
 * fatal. BOT_BYPASS_MODE=off skips the wait entirely.
 */
async function waitForWallCleared(ctx: ExtractContext): Promise<boolean> {
  if (config.botBypass.mode === 'off') return false;
  return ctx.withSoundOn(() => solveOrWaitForUser(ctx));
}

async function solveOrWaitForUser(ctx: ExtractContext): Promise<boolean> {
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
  log('[google]   bot wall not cleared before timeout', 'warn');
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
 * 'blocked' means the wall outlasted the timeout.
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

/** The clean, distinct result links on the loaded SERP. */
async function readResultLinks(ctx: ExtractContext): Promise<string[]> {
  const hrefs = await unwrapGotoLinks(
    ctx,
    ((await ctx.evaluate(SERP_ANCHOR_JS)) as string[] | null) ?? [],
  );
  const cleaned = hrefs.map(cleanResultLink).filter((u): u is string => u !== null);
  return [...new Set(cleaned)];
}

// Google's whole answer to a query with no results, in English since every query asks for hl=en.
const NO_MATCH_JS = `/did not match any documents/i.test(document.body ? document.body.innerText : '')`;
const HAS_RESULTS_BOX_JS = `!!document.querySelector('#search, #rso')`;

type PageVerdict = { kind: 'results'; links: string[] } | { kind: 'empty' } | { kind: 'blocked' };

/** Waits out the landing, then reads the page as results, Google's no-results answer, or a wall. */
async function readLoadedPage(ctx: ExtractContext, url: string): Promise<PageVerdict> {
  if ((await settleAfterNav(ctx, url)) === 'blocked') return { kind: 'blocked' };
  const links = await readResultLinks(ctx);
  if (links.length > 0) return { kind: 'results', links };
  if ((await ctx.evaluate(NO_MATCH_JS)) === true) return { kind: 'empty' };
  if ((await ctx.evaluate(HAS_RESULTS_BOX_JS)) === true) return { kind: 'empty' };
  // Neither Google's answer nor its results box (a consent screen): no verdict on the query or the profile.
  return { kind: 'results', links: [] };
}

/** The active search profile's folder name, which the rotation's own log lines use too. */
const searchProfileName = (): string => path.basename(getSearchProfileDir());

/**
 * A result naming a board [src/ats/](../ats/) does not hold is the only route to
 * that employer's postings — see ../ats/CLAUDE.md for why the link is still fetched.
 */
function atsBoardsIn(urls: string[]): Array<{ provider: string; token: string }> {
  return urls.map(boardFromUrl).filter((b): b is { provider: string; token: string } => b !== null);
}

interface Sweep {
  ctx: ExtractContext;
  days: number;
  /** The store's postings, keyed as it records them: a page of them says nothing about the next one. */
  known: ReadonlySet<string>;
  /** The first link listed for each posting, by the same key. */
  found: Map<string, string>;
  registered: number;
  pagesLoaded: number;
  newLinks: number;
  /** SERP loads on the current search profile, and how many it takes before rotating. */
  profileLoads: number;
  rotateAt: number;
  /** The queries in a row whose page 1 came back empty on the current profile. */
  emptyStreak: SweepQuery[];
  /** Rotations a soft block or a held wall may still take: one per pool profile, so an outage cannot rotate forever. */
  extraRotationsLeft: number;
}

/** A query due to be read, with what an earlier read of it on another profile left. */
interface QueuedQuery {
  query: SweepQuery;
  /** Pages a walled read took before the wall. */
  readPages: number;
  /** Read empty on the profile before, so a second empty read is Google's answer, not the profile's. */
  isEmptyRetry: boolean;
}

const queryOf = (query: SweepQuery) => ({ pass: query.pass, site: query.target.site });

/** Each link the scraper would claim, with the key the store records its posting under. */
function postingsIn(links: string[]): Array<{ url: string; key: string }> {
  return links.flatMap((url) => {
    const link = readPostingLink(url);
    return link.kind === 'posting' ? [{ url, key: link.key }] : [];
  });
}

interface PageTally {
  /** Postings this sweep had not seen, by their listed link. */
  unseen: string[];
  /** Of those, the ones the store lacks too. */
  fresh: number;
  /** Links the store holds, or that are never claimed (blacklisted, a file). */
  known: number;
}

/** Records the page's postings this sweep has not seen yet. */
function takeUnseen(sweep: Sweep, links: string[]): PageTally {
  const postings = postingsIn(links);
  const tally: PageTally = { unseen: [], fresh: 0, known: links.length };
  for (const { url, key } of postings) {
    const isStored = sweep.known.has(key);
    if (!isStored) tally.known--;
    if (sweep.found.has(key)) continue;
    sweep.found.set(key, url);
    tally.unseen.push(url);
    if (!isStored) tally.fresh++;
  }
  return tally;
}

/** A board missed here is registered the next time Google lists it, so a failure costs nothing but time. */
async function registerBoardsIn(sweep: Sweep, urls: string[]): Promise<void> {
  const boards = atsBoardsIn(urls);
  if (boards.length === 0) return;
  try {
    sweep.registered += (await api.registerBoards(boards)).added;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    log(`[google]   registering ${boards.length} ATS boards failed: ${reason}`, 'warn');
  }
}

type ReadPage = Exclude<PageVerdict, { kind: 'blocked' }>;

/** Emits the page's links this sweep has not seen yet; returns how many the store lacks too. */
async function takeResultPage(
  sweep: Sweep,
  query: SweepQuery,
  page: number,
  verdict: ReadPage,
): Promise<number> {
  const links = verdict.kind === 'results' ? verdict.links : [];
  const { unseen, fresh, known } = takeUnseen(sweep, links);
  const at = { ...queryOf(query), profile: searchProfileName(), page };
  fmt.googlePage.log({ ...at, verdict: verdict.kind, links: links.length, fresh, known });
  for (const url of unseen) fmt.googleLink.log({ ...at, url });
  sweep.newLinks += fresh;
  if (unseen.length === 0) return fresh;
  sweep.ctx.emitLinks?.(unseen);
  // The scraper dedups across boards, so overlapping the rest of the sweep is safe.
  await registerBoardsIn(sweep, unseen);
  return fresh;
}

const HAS_NEXT_JS = `!!document.querySelector('#pnnext')`;

async function canTurnPage(
  ctx: ExtractContext,
  knownInARow: number,
  page: number,
): Promise<boolean> {
  if (page >= MAX_PAGES || knownInARow >= MAX_KNOWN_PAGES_IN_A_ROW) return false;
  return (await ctx.evaluate(HAS_NEXT_JS)) === true;
}

const NAV_POLL_MS = 250;
const NAV_TIMEOUT_FLOOR_MS = 6000;

/** The click returns before the navigation commits; settling then reads the old page a second time. */
async function hasLeftPage(ctx: ExtractContext, before: unknown): Promise<boolean> {
  const timeoutMs = Math.max(ctx.waitMs, NAV_TIMEOUT_FLOOR_MS);
  for (let waited = 0; waited < timeoutMs; waited += NAV_POLL_MS) {
    await ctx.sleep(NAV_POLL_MS);
    const href = await ctx.evaluate('location.href');
    if (typeof href === 'string' && href !== before) return true;
  }
  log('[google]   Next was clicked but the page stayed — ending this query', 'warn');
  return false;
}

/**
 * Reads on through `#pnnext` only, skimming to the bottom first: the click carries a
 * referer, and a direct `start=` load is the load-then-jump Google flags.
 */
async function turnPage(ctx: ExtractContext): Promise<boolean> {
  await humanReadPage(ctx);
  const before = await ctx.evaluate('location.href');
  if (!(await ctx.humanClick('#pnnext'))) return false;
  return hasLeftPage(ctx, before);
}

/** Google rewrites the other parameters of a landed URL, so the query alone identifies it. */
function searchQueryOf(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  try {
    return new URL(href).searchParams.get('q');
  } catch {
    return null;
  }
}

/** The scraper already landed on the first query (resolveUrl), so that one is not loaded twice. */
async function openQuery(ctx: ExtractContext, url: string, isFirst: boolean): Promise<void> {
  if (isFirst && searchQueryOf(await ctx.evaluate('location.href')) === searchQueryOf(url)) return;
  await ctx.evaluate(`location.assign(${JSON.stringify(url)})`);
}

type PageStep = { kind: 'read'; fresh: number } | { kind: 'empty' } | { kind: 'blocked' };

async function readQueryPage(
  sweep: Sweep,
  query: SweepQuery,
  page: number,
  url: string,
): Promise<PageStep> {
  const verdict = await readLoadedPage(sweep.ctx, url);
  if (verdict.kind === 'blocked') return verdict;
  sweep.pagesLoaded++;
  sweep.profileLoads++;
  const fresh = await takeResultPage(sweep, query, page, verdict);
  return verdict.kind === 'empty' ? verdict : { kind: 'read', fresh };
}

/** How a query's read ended: `empty` only when its page 1 had no results, since a later one ends it as read. */
type QueryOutcome = { kind: 'read' } | { kind: 'empty' } | { kind: 'blocked'; page: number };

async function sweepQuery(
  sweep: Sweep,
  { query, readPages }: QueuedQuery,
  isFirst: boolean,
): Promise<QueryOutcome> {
  const { ctx } = sweep;
  let knownInARow = 0;
  for (let page = 1; ; page++) {
    const start = (page - 1) * RESULTS_PER_PAGE;
    const url = buildBoardSearchUrl(query.target.site, query.pass, sweep.days, start);
    if (page === 1) await openQuery(ctx, url, isFirst);
    const step = await readQueryPage(sweep, query, page, url);
    if (step.kind === 'blocked') return { kind: 'blocked', page };
    if (step.kind === 'empty') return page === 1 ? step : { kind: 'read' };
    // A walled read's pages are this sweep's own finds on the re-read, and say nothing of the next one.
    if (page > readPages) knownInARow = step.fresh === 0 ? knownInARow + 1 : 0;
    if (!(await canTurnPage(ctx, knownInARow, page))) return { kind: 'read' };
    if (!(await turnPage(ctx))) return { kind: 'read' };
  }
}

/** False when the relaunch failed, which leaves a dead connection. */
async function rotateProfile(sweep: Sweep): Promise<boolean> {
  try {
    await sweep.ctx.rotateSearchProfile?.();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    log(`[google]   profile rotation failed: ${reason} — stopping sweep`, 'warn');
    return false;
  }
  sweep.profileLoads = 0;
  sweep.rotateAt = nextRotationThreshold();
  sweep.emptyStreak = [];
  return true;
}

/**
 * Caps a profile's page loads so none looks like it is hammering Google. Never after the
 * final query — that profile would go unused this run. False when the relaunch failed.
 */
async function rotateIfDue(sweep: Sweep, isLastQuery: boolean): Promise<boolean> {
  if (!sweep.ctx.rotateSearchProfile || isLastQuery || sweep.profileLoads < sweep.rotateAt) {
    return true;
  }
  return rotateProfile(sweep);
}

/** The hook is a no-op on a pool of one, so only two or more profiles can move off a bad one. */
const hasProfilePool = (ctx: ExtractContext): boolean =>
  ctx.rotateSearchProfile !== undefined && config.searchProfileDirs.length > 1;

async function rotateOffBadProfile(sweep: Sweep): Promise<boolean> {
  sweep.extraRotationsLeft--;
  return rotateProfile(sweep);
}

function softBlockOutcome(sweep: Sweep): fmt.GoogleSoftBlockOutcome {
  if (!hasProfilePool(sweep.ctx)) return 'no pool';
  return sweep.extraRotationsLeft > 0 ? 'rotated' : 'budget spent';
}

/** Google's no-results answer to every query is how a profile was soft-blocked (2026-10-23). */
async function onEmptyQuery(sweep: Sweep, query: SweepQuery): Promise<QueuedQuery[] | 'stop'> {
  sweep.emptyStreak.push(query);
  if (sweep.emptyStreak.length < SOFT_BLOCK_STREAK) return [];
  const queries = sweep.emptyStreak;
  const outcome = softBlockOutcome(sweep);
  fmt.googleSoftBlock.log({
    profile: searchProfileName(),
    queries: queries.map(queryOf),
    outcome,
  });
  sweep.emptyStreak = [];
  if (outcome !== 'rotated') return [];
  if (!(await rotateOffBadProfile(sweep))) return 'stop';
  return queries.map((retried) => ({ query: retried, readPages: 0, isEmptyRetry: true }));
}

/** A wall the solver and the user both left standing: the next profile reads the query from page 1. */
async function onHeldWall(
  sweep: Sweep,
  item: QueuedQuery,
  page: number,
): Promise<QueuedQuery[] | 'stop'> {
  if (sweep.extraRotationsLeft <= 0) {
    log('[google]   no profile left to rotate to — stopping search sweep', 'warn');
    return 'stop';
  }
  fmt.googleWallRotated.log({ profile: searchProfileName(), ...queryOf(item.query), page });
  if (!(await rotateOffBadProfile(sweep))) return 'stop';
  return [{ ...item, readPages: Math.max(item.readPages, page - 1) }];
}

/** The queries a read leaves to do next, or 'stop' when the sweep cannot go on. */
async function followUp(
  sweep: Sweep,
  item: QueuedQuery,
  outcome: QueryOutcome,
): Promise<QueuedQuery[] | 'stop'> {
  switch (outcome.kind) {
    case 'read':
      sweep.emptyStreak = [];
      return [];
    case 'empty':
      return item.isEmptyRetry ? [] : onEmptyQuery(sweep, item.query);
    case 'blocked':
      return onHeldWall(sweep, item, outcome.page);
  }
}

/** 'stopped' when a wall or a failed rotation ended the sweep before its last query. */
async function runSweep(sweep: Sweep): Promise<'done' | 'stopped'> {
  const queue: QueuedQuery[] = SWEEP_QUERIES.map((query) => ({
    query,
    readPages: 0,
    isEmptyRetry: false,
  }));
  // A re-read goes in right after the query that caused it, so the queue grows as it is walked.
  for (let i = 0; i < queue.length; i++) {
    const next = await followUp(sweep, queue[i], await sweepQuery(sweep, queue[i], i === 0));
    if (next === 'stop') return 'stopped';
    queue.splice(i + 1, 0, ...next);
    // Pause between queries so consecutive ones aren't machine-gun-fast.
    await humanPause(sweep.ctx, 2500, 0.5);
    if (!(await rotateIfDue(sweep, i === queue.length - 1))) return 'stopped';
  }
  return 'done';
}

async function startSweep(ctx: ExtractContext): Promise<Sweep> {
  gotoTargets.clear();
  return {
    ctx,
    days: config.maxAgeDays,
    known: new Set(await api.knownUrls()),
    found: new Map(),
    registered: 0,
    pagesLoaded: 0,
    newLinks: 0,
    profileLoads: 0,
    rotateAt: nextRotationThreshold(),
    emptyStreak: [],
    extraRotationsLeft: hasProfilePool(ctx) ? config.searchProfileDirs.length : 0,
  };
}

async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  const sweep = await startSweep(ctx);
  warnOfTrimmedQueries(sweep.days);
  if ((await runSweep(sweep)) === 'done') {
    fmt.googleSweepDone.log({
      links: sweep.found.size,
      pages: sweep.pagesLoaded,
      newLinks: sweep.newLinks,
      boards: sweep.registered,
    });
  }
  return [...sweep.found.values()];
}

export const googleHandler: SiteHandler = {
  name: 'google',
  // Lands on the first query's first page; the extractor reads it there and sweeps the rest,
  // streamed page by page so main-browser detail fetching overlaps the remaining sweep.
  resolveUrl: () =>
    buildBoardSearchUrl(SWEEP_QUERIES[0].target.site, SWEEP_QUERIES[0].pass, config.maxAgeDays),
  listSource: { kind: LIST_SOURCE.interactive, extract: interactiveExtract, isStreaming: true },
  // The throwaway-profile browser, never the user's Google login. CLAUDE.md
  // covers why `humanInput` is deliberately absent here.
  useSearchBrowser: true,
  // One sweep per run: the scraper drops a second Google line, and in series no Google line shares the search browser with another.
  serialEntries: true,
  // Results span many ATS boards — fetch each detail page with its own handler.
  perDomainDetailFetch: true,
  // SERP snippets trip the phrase heuristics; the auth-redirect and /sorry
  // checks still apply.
  skipTextBlockCheck: true,
  // One page at a time — keeps the aggregate detail load gentle across boards.
  maxFetchWorkers: 1,
};
