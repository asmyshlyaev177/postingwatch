import fs from 'node:fs';
import * as cheerio from 'cheerio';
import {
  clearCdpEndpointCache,
  closeAllTabs,
  forEachPageParallel,
  resolveCdpEndpoint,
  rotateSearchProfile,
} from './browser.js';
import { getHandler } from './handlers/index.js';
import type { SiteHandler } from './handlers/index.js';
import { genericHandler } from './handlers/generic.js';
import { readJobPostingsLd } from './handlers/html-utils.js';
import { readPostingLink } from './posting-link.js';
import type { BotWall } from './anti-bot/bot-bypass.js';
import { fetchApplyQuestions } from './ats/apply-forms.js';
import * as api from './client.js';
import { detailProfileOf, type DetailCallback, type DetailMeta } from './detail-pool.js';
import { DETAIL_SOURCE, detailSourceOf, listSourceOf } from './handlers/types.js';
import type { DetailSource } from './handlers/types.js';
import { fetchPageHttp } from './http-page.js';
import { runListSource } from './list-source.js';
import type { ListBatch, PageVerdict } from './list-source.js';
import { judgePageAnswer } from './page-verdict.js';
import { runPool } from './pool.js';
import { config } from '@postingwatch/core/config';
import { log, logEvent, withSite } from '@postingwatch/core/debug';
import * as fmt from '@postingwatch/core/log-formats';
import { canonicalUrl } from '@postingwatch/core/url';
import { isSpecificJobUrl } from '@postingwatch/core/utils';
import type { JobFacts, SiteConfig } from '@postingwatch/core/types';
import { pageParseOf } from './handler-health.js';
import type { PageParse } from './handler-health.js';
import type { FetchResult } from './types.js';

fmt.setLogEvent(logEvent);

// ── Blocked-page detection ────────────────────────────────────────────────────

const AUTH_URL_PATTERNS = [
  /\/login/i,
  /\/log[-_]?in/i,
  /\/signin/i,
  /\/sign[-_]in/i,
  /\/auth/i,
  /\/authenticate/i,
  /\/session/i,
  /\/sso/i,
  /\/users\/sign/i,
  /\/account\/login/i,
  /accounts\.google\.com/i,
  /login\.microsoftonline\.com/i,
  /login\.live\.com/i,
];

const AUTH_TEXT_PHRASES = [
  'sign in to',
  'log in to',
  'please sign in',
  'please log in',
  'enter your password',
  'enter your email',
  'enter your email address',
  'authentication required',
  'you must be logged in',
  'access denied',
  'join to apply',
  'create an account to',
  'register to view',
  'send security code',
  'send magic link',
];

const ERROR_TEXT_PHRASES = [
  'page not found',
  '404 error',
  '404 not found',
  'internal server error',
  'server error',
  '500 error',
  'service unavailable',
  'something went wrong',
  'an error occurred',
  'this page does not exist',
  'the page you requested was not found',
];

/**
 * Null when the page looks healthy, else why it's blocked:
 * 'auth' login wall, 'bot' a bot wall of either kind, 'error' a 4xx/5xx page.
 */
function detectBlockedPage(
  currentUrl: string,
  expectedUrl: string,
  pageText: string,
  wall: BotWall | null,
  textChecks = true,
): 'auth' | 'bot' | 'error' | null {
  try {
    const cur = new URL(currentUrl);
    const exp = new URL(expectedUrl);
    if (cur.origin !== exp.origin) return 'auth';
    if (cur.pathname !== exp.pathname && AUTH_URL_PATTERNS.some((p) => p.test(currentUrl))) {
      return 'auth';
    }
  } catch {
    // malformed URL — fall through to text check
  }

  const lc = pageText.toLowerCase();

  // Aggregators set textChecks=false: their snippets false-positive the phrase
  // heuristics. The cross-origin auth check and the bot check still apply.
  if (textChecks && AUTH_TEXT_PHRASES.filter((p) => lc.includes(p)).length >= 2) return 'auth';
  if (wall) return 'bot';
  if (textChecks && ERROR_TEXT_PHRASES.some((p) => lc.includes(p))) return 'error';

  return null;
}

// ── URL deduplication ─────────────────────────────────────────────────────────

/**
 * Each link as the posting it names, the first per canonical form (the key the
 * API records under); `seen` carries across batches.
 */
function uniquePostingUrls(urls: string[], seen = new Set<string>()): string[] {
  const postings: string[] = [];
  for (const url of urls) {
    // A form lacks its posting's text: 41 of the 74 postings read only as their
    // form were dropped for no keywords (2026-09-29, handlers/CLAUDE.md).
    const link = readPostingLink(url);
    if (link.posting !== url) fmt.scraperReadAsPosting.log({ url, posting: link.posting });
    if (link.kind === 'blacklisted') {
      fmt.scraperBlacklistedUrl.log({ url: link.posting, entry: link.entry });
      continue;
    }
    if (link.kind === 'file') {
      fmt.scraperFileLink.log({ url: link.posting, extension: link.extension });
      continue;
    }
    if (seen.has(link.key)) continue;
    seen.add(link.key);
    postings.push(link.posting);
  }
  return postings;
}

// ── Detail page → facts ───────────────────────────────────────────────────────

/**
 * The FetchResult to return early with, or null to proceed.
 *
 * `trustHandlerLinks` covers an interactive source that came back with
 * links: the landed page is just wherever the sweep stopped, often a /sorry wall
 * hit AFTER earlier boards yielded results, so its verdict must not discard them.
 */
function blockedPageResult(
  site: SiteConfig,
  handler: SiteHandler,
  navUrl: string,
  { currentUrl, text, wall }: { currentUrl: string; text: string; wall: BotWall | null },
  landedUrl: string,
  trustHandlerLinks: boolean,
): FetchResult | null {
  // Wins outright: it catches silent login-wall redirects the generic
  // heuristics miss.
  if (handler.isAuthRedirect?.(currentUrl, navUrl)) {
    fmt.scraperAuthWall.log({ siteName: site.name, currentUrl, check: 'handler redirect check' });
    return { site, submitted: 0, authRequired: true, landedUrl };
  }
  const blocked = detectBlockedPage(currentUrl, navUrl, text, wall, !handler.skipTextBlockCheck);
  if (!blocked) return null;
  if (trustHandlerLinks) {
    log(
      `[scraper] ${site.name}: landed on a '${blocked}' page (${currentUrl}) but its extractor ` +
        `returned links — processing them instead of discarding`,
      'warn',
    );
    return null;
  }
  // A handler owning auth detection overrides the text-phrase verdict, which
  // false-positives on "join to apply" chrome. bot/error still stand.
  const skipAuthVerdict =
    blocked === 'auth' && handler.isAuthRedirect?.(currentUrl, navUrl) === false;
  if (blocked === 'auth' && !skipAuthVerdict) {
    fmt.scraperAuthWall.log({ siteName: site.name, currentUrl });
    return { site, submitted: 0, authRequired: true, landedUrl };
  }
  if (blocked === 'bot') {
    fmt.scraperSiteBotBlocked.log({ siteName: site.name, currentUrl });
    return { site, submitted: 0, botBlocked: true, landedUrl };
  }
  if (blocked === 'error') {
    fmt.scraperSiteErrorPage.log({ siteName: site.name, currentUrl });
    return { site, submitted: 0, error: `Error page returned for ${site.url}` };
  }
  return null;
}

/** The handler reading a detail page: the board the fetch landed on unless one is named. */
const parserOf = (facts: JobFacts, parser?: SiteHandler): SiteHandler =>
  parser ?? getHandler(facts.resolvedUrl ?? facts.url);

/**
 * Facts only — a mismatch or an excluded location is the classifier's verdict,
 * not this one's. Read by `parser`, else the handler for the landed URL.
 */
export function factsFromPage(
  site: SiteConfig,
  listedUrl: string,
  pageText: string,
  meta: DetailMeta,
  parser?: SiteHandler,
): JobFacts {
  // A stalled navigation leaves location.href at about:blank or chrome-error://,
  // which the API contract rejects — the 400 would lose the posting.
  const effectiveUrl = /^https?:\/\//.test(meta.resolvedUrl) ? meta.resolvedUrl : listedUrl;
  const facts: JobFacts = { url: listedUrl, site: site.name, text: pageText };
  if (effectiveUrl !== listedUrl) facts.resolvedUrl = effectiveUrl;
  if (meta.botWall) facts.botWall = meta.botWall;
  if (meta.networkIdleTimedOut) facts.networkIdleTimedOut = true;
  if (meta.botWall || !pageText) return facts;

  const handler = parserOf(facts, parser);
  facts.handler = handler.name;
  const html = meta.html ?? '';
  if (handler.parseWorkTypes !== undefined) {
    const workTypes = handler.parseWorkTypes(html, effectiveUrl);
    if (workTypes.length > 0) facts.workTypes = workTypes;
    if (handler.workTypeSkipUnknown) facts.workTypeSkipUnknown = true;
  }
  const location = handler.parseLocation?.(html, effectiveUrl);
  if (location) facts.location = location;
  const skipReason = handler.shouldSkipDetail?.(html);
  if (skipReason) facts.skipReason = skipReason;

  const parsed = handler.parseDetailPage?.(html, effectiveUrl);
  const title = parsed?.title || meta.title;
  if (title) facts.title = title;
  if (parsed?.company) facts.company = parsed.company;
  const posted = parsed?.date || meta.date;
  if (posted) facts.posted = posted;
  if (parsed?.description) facts.description = parsed.description;
  return facts;
}

/**
 * A posting's facts with its vendor's apply-form questions, which often say who may apply
 * when the posting does not. Every detail source passes here, so a board's links get them too.
 */
async function withApplyForm(facts: JobFacts): Promise<JobFacts> {
  // A wall, an empty load or a handler's own skip is never classified on its text.
  if (facts.botWall || facts.skipReason || !facts.text) return facts;
  const applyQuestions = await fetchApplyQuestions(facts.resolvedUrl, facts.url);
  return applyQuestions ? { ...facts, applyQuestions } : facts;
}

// A posting page links "similar jobs" too, but its own address names it (isSpecificJobUrl),
// so only a page with no posting in its URL is judged by what it links; two links is nav.
const MIN_LIST_LINKS = 3;

/**
 * The postings a page links when it is a list rather than one of them, read the way a
 * generic board's list is. Null for a posting page, a wall or an empty load.
 */
function listedPostings(facts: JobFacts, html: string): string[] | null {
  if (facts.botWall || !facts.text || isSpecificJobUrl(facts.url)) return null;
  // Slug-only boards (euremotejobs, nofluffjobs, Recruitee) name no id in the URL; their
  // JobPosting JSON-LD says what the page is, and no list page measured carried one.
  if (readJobPostingsLd(cheerio.load(html)).length > 0) return null;
  const pageUrl = facts.resolvedUrl ?? facts.url;
  const own = canonicalUrl(pageUrl);
  const links = genericHandler.parseListPageLinks!(html, pageUrl).filter(
    (link) => canonicalUrl(link) !== own,
  );
  return links.length >= MIN_LIST_LINKS ? links : null;
}

/** A list page read this run and the postings it links. */
interface FoundList {
  url: string;
  postings: string[];
}

/** The lists none of whose postings the budget left unfetched; `cut` holds the keys it left. */
const listsFullyTaken = (lists: FoundList[], cut: Set<string>): string[] =>
  lists
    .filter((list) =>
      list.postings.every((url) => {
        const link = readPostingLink(url);
        return link.kind !== 'posting' || !cut.has(link.key);
      }),
    )
    .map((list) => list.url);

/** A failed record costs the lists one more read next run, never this site's postings. */
async function rememberListPages(urls: string[]): Promise<void> {
  if (urls.length === 0) return;
  try {
    await api.recordListPages(urls);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    for (const url of urls) fmt.scraperWarnListPageNotRecorded.log({ url, error });
  }
}

// ── Detail sources ────────────────────────────────────────────────────────────

/** Facts of one posting, with the handler whose hooks read it (for handler health). */
type FactsCallback = (facts: JobFacts, parser: SiteHandler, html: string) => Promise<void>;

interface DetailRunInput {
  site: SiteConfig;
  /** The list handler: the owner of a cached payload, whatever board a URL resolves to. */
  handler: SiteHandler;
  /** The handler a page is fetched and read as; the list handler unless the list spans boards. */
  pageHandler: SiteHandler;
  workers: number;
  submit: (facts: JobFacts) => Promise<void>;
  onFacts: FactsCallback;
}

interface DetailRunner {
  run: (urls: string[], input: DetailRunInput) => Promise<void>;
  /** False where a run with no links is not a broken parser, so site health is left alone. */
  isCountedForHealth: boolean;
}

/** A loaded page into facts; one that said nothing of the posting leaves its link for the next fetch. */
const pageCallback =
  ({ site, onFacts }: DetailRunInput): DetailCallback =>
  async (url, pageText, meta) => {
    if (meta.retryReason)
      return void fmt.scraperRetryNextFetch.log({ url, reason: meta.retryReason });
    const facts = factsFromPage(site, url, pageText, meta);
    await onFacts(facts, parserOf(facts), meta.html);
  };

async function runBrowserDetails(urls: string[], input: DetailRunInput): Promise<void> {
  await forEachPageParallel(
    urls,
    {
      workers: input.workers,
      waitMs: input.site.waitMs ?? 2000,
      profile: detailProfileOf(input.pageHandler),
    },
    pageCallback(input),
  );
}

// Boards that server-render the whole posting, so no browser and no session
// cookie are needed. See handlers/CLAUDE.md.
async function runHttpDetails(urls: string[], input: DetailRunInput): Promise<void> {
  const callback = pageCallback(input);
  await runPool(urls, { concurrency: input.workers }, async (url, { stop }) => {
    try {
      const { text, html, resolvedUrl, status, title } = await fetchPageHttp(url);
      log(`[scraper] httpFetch ${url} → ${text.length} chars`);
      const { wall, retryReason } = judgePageAnswer({ text, title, url: resolvedUrl, status });
      const meta = { title: '', date: '', resolvedUrl, html, botWall: wall?.kind, retryReason };
      const cont = await callback(url, text, meta);
      if (cont === false) stop();
    } catch (err) {
      log(
        `[scraper] httpFetch error for ${url}: ${err instanceof Error ? err.message : String(err)}`,
        'warn',
      );
    }
  });
}

/**
 * Postings the list handler already has in hand, so no page is loaded. Each still waits on
 * its vendor's apply form (and SmartRecruiters on its body), so they run `workers` at a time.
 */
async function runCachedDetails(urls: string[], input: DetailRunInput): Promise<void> {
  const { site, handler } = input;
  const source = handler.detailSource as Extract<DetailSource, { kind: 'cached' }>;
  await runPool(urls, { concurrency: input.workers }, async (url) => {
    try {
      const posting = await source.read(url);
      if (!posting) return;
      await input.onFacts({ url, site: site.name, handler: handler.name, ...posting }, handler, '');
    } catch (err) {
      log(
        `[scraper] cached detail error for ${url}: ${err instanceof Error ? err.message : String(err)}`,
        'warn',
      );
    }
  });
}

/** The handler vouches for its links: one entry per URL, no classification. For "status only" sites. */
async function runNoDetails(
  urls: string[],
  { site, handler, submit }: DetailRunInput,
): Promise<void> {
  const source = handler.detailSource as Extract<DetailSource, { kind: 'none' }>;
  for (const url of urls) {
    await submit({
      url,
      site: site.name,
      text: '',
      title: source.entryTitle(url),
      skipClassification: true,
    });
  }
  fmt.scraperLinksStatusOnly.log({ siteName: site.name, links: urls.length, unseen: urls.length });
}

const DETAIL_RUNNERS: Record<DetailSource['kind'], DetailRunner> = {
  [DETAIL_SOURCE.browser]: { run: runBrowserDetails, isCountedForHealth: true },
  [DETAIL_SOURCE.http]: { run: runHttpDetails, isCountedForHealth: true },
  [DETAIL_SOURCE.cached]: { run: runCachedDetails, isCountedForHealth: true },
  [DETAIL_SOURCE.none]: { run: runNoDetails, isCountedForHealth: false },
};

// ── Per-site fetch ────────────────────────────────────────────────────────────

// Concurrent sites share one log file, so withSite tags each record rather than
// leaving readers to infer the site from the most recent "Checking:" line.
export function scrapeSite(site: SiteConfig): Promise<FetchResult> {
  return withSite(site.name, () => scrapeSiteInner(site));
}

/** The claimed, budgeted share of one batch, logged the way site health and the dashboard read it. */
async function claimBatch(
  batch: ListBatch,
  seenPostings: Set<string>,
  takeBudget: (urls: string[]) => string[],
  onCounts: (counts: { links: number; jobLinks: number; unseen: number; fetching: number }) => void,
): Promise<string[]> {
  const jobLinks = uniquePostingUrls(batch.urls, seenPostings);
  // The API claims the unseen ones in the same call, so a concurrent site
  // worker listing the same job gets nothing back for it.
  const { unseen } = await api.filterLinks(jobLinks);
  const take = takeBudget(unseen);
  onCounts({
    links: batch.listed.length,
    jobLinks: jobLinks.length,
    unseen: unseen.length,
    fetching: take.length,
  });
  // Logged before any empty-batch bail — an all-seen batch is what the
  // dashboard's "seen" view reports.
  fmt.scraperLinksDebug.log({
    jobLinks,
    toFetch: take,
    unseenLinks: unseen,
    allLinks: batch.listed,
  });
  return take;
}

async function scrapeSiteInner(site: SiteConfig): Promise<FetchResult> {
  fmt.scraperChecking.log({ siteName: site.name, url: site.url });
  const parses: PageParse[] = [];

  try {
    const handler = getHandler(site.url);
    // A handler may rewrite the target (Google injects `after:<date>`), and
    // every check below compares the landed URL against this, not site.url.
    const navUrl = handler.resolveUrl?.(site.url) ?? site.url;
    const verdict: PageVerdict = (content, isTrusted) =>
      blockedPageResult(site, handler, navUrl, content, content.currentUrl, isTrusted);
    const list = runListSource(listSourceOf(handler), { site, handler, navUrl, verdict });
    const detail = DETAIL_RUNNERS[detailSourceOf(handler).kind];

    // Each posting once per site, across the list's batches and the lists found among them.
    const seenPostings = new Set<string>();
    // A list reached as a detail page hands over its postings, fetched after the batch
    // that found it, so the tab count stays at `workers`.
    const foundLists: FoundList[] = [];
    // Unseen postings the budget left: a list leading to one is not recorded, so it is read again.
    const cutPostings = new Set<string>();

    // Feeds the cross-run handler-health check in site-health.ts.
    const linkStats = { links: 0, jobLinks: 0 };
    const logLinks = (a: { links: number; jobLinks: number; unseen: number; fetching: number }) => {
      linkStats.links += a.links;
      linkStats.jobLinks += a.jobLinks;
      fmt.scraperLinks.log({ siteName: site.name, ...a });
    };
    let submitted = 0;
    const submit = async (facts: JobFacts): Promise<void> => {
      await api.submitJob(facts);
      submitted++;
    };

    const workers = handler.maxFetchWorkers
      ? Math.min(handler.maxFetchWorkers, config.fetchWorkers)
      : config.fetchWorkers;
    const onFacts: FactsCallback = async (facts, parser, html) => {
      const postings = listedPostings(facts, html);
      if (postings) {
        fmt.scraperListPage.log({ url: facts.url, postings: postings.length });
        foundLists.push({ url: facts.url, postings });
        return;
      }
      const parse = pageParseOf(parser, facts, handler);
      if (parse) {
        parses.push(parse);
        for (const field of parse.missed.filter((f) => parse.required.includes(f))) {
          fmt.scraperWarnFieldNotParsed.log({ handler: parse.handler, field, url: facts.url });
        }
      }
      await submit(await withApplyForm(facts));
    };
    // An aggregator's result is read the way its own board reads it (handlers/CLAUDE.md,
    // perDomainDetailFetch); only a page source is borrowed, `cached` and `none` stay the list's.
    const runnerFor = (pageHandler: SiteHandler): DetailRunner => {
      if (!handler.perDomainDetailFetch) return detail;
      const kind = detailSourceOf(pageHandler).kind;
      return kind === DETAIL_SOURCE.http || kind === DETAIL_SOURCE.browser
        ? DETAIL_RUNNERS[kind]
        : detail;
    };
    // A board's own cap holds wherever its pages are read, a feed listing them included.
    const fetchDetails = (pageHandler: SiteHandler, urls: string[]): Promise<void> =>
      runnerFor(pageHandler).run(urls, {
        site,
        handler,
        pageHandler,
        workers: Math.min(workers, pageHandler.maxFetchWorkers ?? workers),
        submit,
        onFacts,
      });

    // One allowance for every dispatch, streamed batches included.
    let fetchBudget = config.maxDetailFetches;
    const takeBudget = (urls: string[]): string[] => {
      const allowed = urls.slice(0, Math.max(0, fetchBudget));
      for (const url of urls.slice(allowed.length)) cutPostings.add(canonicalUrl(url));
      fetchBudget -= allowed.length;
      return allowed;
    };

    // Every detail page uses the LIST handler's profile unless the list spans boards
    // (handlers/CLAUDE.md); the groups run one after another so `workers` bounds the load.
    const dispatchDetailFetch = async (urls: string[]) => {
      if (urls.length === 0) return;
      if (!handler.perDomainDetailFetch) {
        await fetchDetails(handler, urls);
        return;
      }
      const fetchGroups = new Map<SiteHandler, string[]>();
      for (const url of urls) {
        const dh = getHandler(url);
        (fetchGroups.get(dh) ?? fetchGroups.set(dh, []).get(dh)!).push(url);
      }
      for (const [dh, groupUrls] of fetchGroups) await fetchDetails(dh, groupUrls);
    };

    // Claimed only while there is budget, so nothing is held for nobody. A recorded list is skipped
    // for days (re-reads led nowhere, fetcher/src/CLAUDE.md), so only a fully taken one is recorded.
    const drainListPages = async (): Promise<void> => {
      while (foundLists.length > 0 && fetchBudget > 0) {
        const lists = foundLists.splice(0);
        const batch = { urls: lists.flatMap((list) => list.postings), listed: [] };
        await dispatchDetailFetch(await claimBatch(batch, seenPostings, takeBudget, logLinks));
        await rememberListPages(listsFullyTaken(lists, cutPostings));
      }
    };

    for await (const batch of list.batches) {
      if (fetchBudget <= 0) continue; // keep draining the stream, dispatch nothing
      await dispatchDetailFetch(await claimBatch(batch, seenPostings, takeBudget, logLinks));
      await drainListPages();
    }

    const { landedUrl, earlyResult } = await list.landing;
    // Nothing dispatched, so surface the landing's verdict rather than "0 new jobs".
    if (earlyResult && seenPostings.size === 0) return earlyResult;

    fmt.scraperEntriesSubmitted.log({ siteName: site.name, count: submitted });
    return {
      site,
      submitted,
      landedUrl,
      linkStats: detail.isCountedForHealth ? linkStats : undefined,
      parses,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    fmt.scraperSiteError.log({ siteName: site.name, message });
    if (/WebSocket is not open|readyState 3|Target closed|server response: 5\d\d/i.test(message)) {
      clearCdpEndpointCache();
    }
    // The pages read before the error were read all the same.
    return { site, submitted: 0, error: message, parses };
  }
}

// ── Run all ───────────────────────────────────────────────────────────────────

const isGoogleLine = (site: SiteConfig): boolean => getHandler(site.url).name === 'google';

/** The sites with only the first Google line: the sweep covers every target whichever line named it. */
function withOneGoogleLine(sites: SiteConfig[]): SiteConfig[] {
  const repeats = sites.filter(isGoogleLine).slice(1);
  for (const site of repeats) {
    log(
      `[scraper] Skipped ${site.url}: a run sweeps Google once, from the first Google line`,
      'warn',
    );
  }
  return sites.filter((site) => !repeats.includes(site));
}

/** One pool item per site, except that a serialEntries board's entries share one, in order. */
function groupSerialEntries(sites: SiteConfig[]): SiteConfig[][] {
  const groups: SiteConfig[][] = [];
  const serialGroups = new Map<SiteHandler, SiteConfig[]>();
  for (const site of sites) {
    const handler = getHandler(site.url);
    if (!handler.serialEntries) {
      groups.push([site]);
      continue;
    }
    const group = serialGroups.get(handler);
    if (group) {
      group.push(site);
      continue;
    }
    serialGroups.set(handler, [site]);
    groups.push(serialGroups.get(handler)!);
  }
  return groups;
}

export async function runAllSites(sites: SiteConfig[]): Promise<FetchResult[]> {
  fs.mkdirSync(config.dataDir, { recursive: true });

  // The resolver's own message names the fix (install Brave, BROWSER_PATH, Docker for BROWSER_CONTAINER).
  await resolveCdpEndpoint().catch((err: unknown) => {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot reach or launch a browser: ${reason}`, { cause: err });
  });

  await closeAllTabs();

  // No-op unless SEARCH_PROFILE_COUNT>1. Never the main browser.
  await rotateSearchProfile();

  const enabled = withOneGoogleLine(sites.filter((s) => s.enabled));
  if (enabled.length === 0) {
    fmt.scraperNoEnabledSites.log();
    return [];
  }

  try {
    const results = await runPool(
      groupSerialEntries(enabled),
      { concurrency: config.scrapeWorkers },
      async (group) => {
        const groupResults: FetchResult[] = [];
        for (const site of group) groupResults.push(await scrapeSite(site));
        return groupResults;
      },
    );
    return results.flat();
  } finally {
    await closeAllTabs();
  }
}
