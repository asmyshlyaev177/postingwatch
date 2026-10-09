import fs from 'node:fs';
import {
  clearCdpEndpointCache,
  closeAllTabs,
  extractPageContent,
  forEachPageParallel,
  isBrowserReachable,
  rotateSearchProfile,
} from './browser.js';
import { getHandler } from './handlers/index.js';
import type { SiteHandler } from './handlers/index.js';
import { genericHandler } from './handlers/generic.js';
import { waitForDetailContentDefault } from './handlers/wait-content.js';
import { unwrapApplyForm } from './handlers/apply-form.js';
import { workablePostingPage } from './handlers/workable.js';
import { detectBotWall } from './anti-bot/bot-bypass.js';
import type { BotWall } from './anti-bot/bot-bypass.js';
import * as api from './client.js';
import { fetchPageHttp } from './http-page.js';
import { detectOutage } from './outage.js';
import { config } from '@jobbot/core/config';
import { log, logEvent, withSite } from '@jobbot/core/debug';
import * as fmt from '@jobbot/core/log-formats';
import { canonicalUrl } from '@jobbot/core/url';
import { isSpecificJobUrl } from '@jobbot/core/utils';
import type { BotWallKind, JobFacts, SiteConfig } from '@jobbot/core/types';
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
    const posting = unwrapApplyForm(workablePostingPage(url));
    if (posting !== url) fmt.scraperReadAsPosting.log({ url, posting });
    const key = canonicalUrl(posting);
    if (seen.has(key)) continue;
    seen.add(key);
    postings.push(posting);
  }
  return postings;
}

// ── Async queue: streaming link batches ──────────────────────────────────────

class AsyncQueue<T> {
  private buf: T[] = [];
  private waiting: Array<() => void> = [];
  private done = false;

  push(item: T): void {
    this.buf.push(item);
    this.waiting.shift()?.();
  }

  close(): void {
    this.done = true;
    for (const wake of this.waiting) wake();
    this.waiting = [];
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      while (this.buf.length > 0) yield this.buf.shift()!;
      if (this.done) return;
      await new Promise<void>((r) => this.waiting.push(r));
    }
  }
}

// ── Plain-HTTP detail fetcher ─────────────────────────────────────────────────

// For handlers with httpFetchDetail — boards that server-render the whole
// posting, so no browser and no session cookie are needed. See handlers/CLAUDE.md.

type DetailCallback = Parameters<typeof forEachPageParallel>[3];

async function forEachDetailHttp(
  urls: string[],
  workers: number,
  callback: DetailCallback,
): Promise<void> {
  if (urls.length === 0) return;
  const queue = [...urls];
  let abort = false;

  const runWorker = async () => {
    while (queue.length > 0 && !abort) {
      const url = queue.shift()!;
      try {
        const { text, html, resolvedUrl, status, title } = await fetchPageHttp(url);
        log(`[scraper] httpFetch ${url} → ${text.length} chars`);
        // The wall verdict first, as on the browser path: a wall can answer 503 like an outage.
        const wall = detectBotWall({ text, title, url: resolvedUrl, status });
        const retryReason = wall ? undefined : (detectOutage({ status }) ?? undefined);
        const meta = { title: '', date: '', resolvedUrl, html, botWall: wall?.kind, retryReason };
        const cont = await callback(url, text, meta);
        if (cont === false) abort = true;
      } catch (err) {
        log(
          `[scraper] httpFetch error for ${url}: ${err instanceof Error ? err.message : String(err)}`,
          'warn',
        );
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(workers, urls.length) }, runWorker));
}

/**
 * Detail pages a list handler already has in hand — no request at all. Serial
 * because there is nothing to wait on, except the one provider that hydrates a
 * missing body over HTTP.
 */
async function forEachDetailCached(
  fetchContent: NonNullable<SiteHandler['fetchDetailContent']>,
  urls: string[],
  callback: DetailCallback,
): Promise<void> {
  for (const url of urls) {
    try {
      const content = await fetchContent(url);
      if (!content) continue;
      const cont = await callback(url, content.text, {
        title: '',
        date: '',
        resolvedUrl: url,
        html: content.html,
      });
      if (cont === false) return;
    } catch (err) {
      log(
        `[scraper] cached detail error for ${url}: ${err instanceof Error ? err.message : String(err)}`,
        'warn',
      );
    }
  }
}

// ── Detail page → facts ───────────────────────────────────────────────────────

/** Metadata a detail fetch returns for one page (see forEachPageParallel). */
type DetailMeta = {
  title: string;
  date: string;
  resolvedUrl: string;
  botWall?: BotWallKind;
  retryReason?: string;
  html: string;
  networkIdleTimedOut?: boolean;
};

/**
 * The FetchResult to return early with, or null to proceed.
 *
 * `trustHandlerLinks` covers an interactiveExtract handler that came back with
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
      `[scraper] ${site.name}: landed on a '${blocked}' page (${currentUrl}) but interactiveExtract ` +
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

/** The handler reading a detail page: the payload's owner, else the board the fetch landed on. */
const parserOf = (facts: JobFacts, contentOwner?: SiteHandler): SiteHandler =>
  contentOwner ?? getHandler(facts.resolvedUrl ?? facts.url);

/**
 * Facts only — a mismatch or an excluded location is the classifier's verdict,
 * not this one's. Read by the content owner, or the handler for the landed URL.
 */
export function factsFromPage(
  site: SiteConfig,
  listedUrl: string,
  pageText: string,
  meta: DetailMeta,
  contentOwner?: SiteHandler,
): JobFacts {
  // A stalled navigation leaves location.href at about:blank or chrome-error://,
  // which the API contract rejects — the 400 would lose the posting.
  const effectiveUrl = /^https?:\/\//.test(meta.resolvedUrl) ? meta.resolvedUrl : listedUrl;
  const facts: JobFacts = { url: listedUrl, site: site.name, text: pageText };
  if (effectiveUrl !== listedUrl) facts.resolvedUrl = effectiveUrl;
  if (meta.botWall) facts.botWall = meta.botWall;
  if (meta.networkIdleTimedOut) facts.networkIdleTimedOut = true;
  if (meta.botWall || !pageText) return facts;

  const handler = parserOf(facts, contentOwner);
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

// A posting page links "similar jobs" too, but its own address names it (isSpecificJobUrl),
// so only a page with no posting in its URL is judged by what it links; two links is nav.
const MIN_LIST_LINKS = 3;

/**
 * The postings a page links when it is a list rather than one of them, read the way a
 * generic board's list is. Null for a posting page, a wall or an empty load.
 */
function listedPostings(facts: JobFacts, html: string): string[] | null {
  if (facts.botWall || !facts.text || isSpecificJobUrl(facts.url)) return null;
  const pageUrl = facts.resolvedUrl ?? facts.url;
  const own = canonicalUrl(pageUrl);
  const links = genericHandler.parseListPageLinks!(html, pageUrl).filter(
    (link) => canonicalUrl(link) !== own,
  );
  return links.length >= MIN_LIST_LINKS ? links : null;
}

// ── Per-site fetch ────────────────────────────────────────────────────────────

// Concurrent sites share one log file, so withSite tags each record rather than
// leaving readers to infer the site from the most recent "Checking:" line.
export function scrapeSite(site: SiteConfig): Promise<FetchResult> {
  return withSite(site.name, () => scrapeSiteInner(site));
}

async function scrapeSiteInner(site: SiteConfig): Promise<FetchResult> {
  fmt.scraperChecking.log({ siteName: site.name, url: site.url });
  const parses: PageParse[] = [];

  try {
    const handler = getHandler(site.url);
    // A handler may rewrite the target (Google injects `after:<date>`), and
    // every check below compares the landed URL against this, not site.url.
    const navUrl = handler.resolveUrl?.(site.url) ?? site.url;
    // A streaming handler pushes links board-by-board via ctx.emitLinks; others
    // resolve once, through the return value. See handlers/CLAUDE.md.
    const streaming = !!handler.streamListLinks && !!handler.interactiveExtract;
    const linkBatches = streaming ? new AsyncQueue<string[]>() : undefined;
    // A JSON source (the ATS vendor boards) needs no page at all — it returns
    // its own links, and `text` only has to be non-empty for the checks below.
    const contentPromise = handler.fetchListLinks
      ? handler
          .fetchListLinks()
          .then((links) => ({ text: 'api', html: '', currentUrl: navUrl, links, wall: null }))
      : extractPageContent(
          navUrl,
          site.selector,
          site.waitMs,
          handler ?? undefined,
          linkBatches ? (batch) => linkBatches.push(batch) : undefined,
        );
    // Success or failure, so the consumer's `for await` terminates.
    if (linkBatches) {
      void contentPromise.then(
        () => linkBatches.close(),
        () => linkBatches.close(),
      );
    }

    // Where navigation actually landed, for auth/bot reporting.
    let landedUrl = navUrl;
    // Non-streaming path only: the capped set of URLs to detail-fetch.
    let precomputedToFetch: string[] = [];
    // Each posting once per site, across the list's batches and the lists found among them.
    const seenPostings = new Set<string>();
    // A list reached as a detail page hands over its postings, fetched after the batch
    // that found it, so the tab count stays at `workers`.
    const listPageLinks: string[] = [];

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

    if (!streaming) {
      const content = await contentPromise;
      const { text, html, currentUrl, links } = content;
      landedUrl = currentUrl;
      fmt.scraperLanded.log({ currentUrl, chars: text.length, links: links.length });

      const trustHandlerLinks =
        !!(handler.interactiveExtract || handler.fetchListLinks) && links.length > 0;
      const blockedRes = blockedPageResult(
        site,
        handler,
        navUrl,
        content,
        currentUrl,
        trustHandlerLinks,
      );
      if (blockedRes) return blockedRes;

      if (!text) {
        return { site, submitted: 0, error: 'Empty page content' };
      }
      // Not a broken parser: most ATS runs find nothing new. Returning without
      // linkStats leaves site-health alone, the same as a status-only site.
      if (handler.fetchListLinks && links.length === 0) {
        return { site, submitted: 0, landedUrl: currentUrl };
      }

      // skipDetailFetch handlers vouch for their links: no detail fetch, no
      // classification, one entry per unseen URL. For "status only" sites.
      if (handler?.skipDetailFetch) {
        const { unseen } = await api.filterLinks(links);
        for (const u of unseen) {
          await submit({
            url: u,
            site: site.name,
            text: '',
            title: handler.entryTitle?.(u) ?? site.name,
            skipClassification: true,
          });
        }
        fmt.scraperLinksStatusOnly.log({
          siteName: site.name,
          links: links.length,
          unseen: unseen.length,
        });
        return { site, submitted, landedUrl: currentUrl };
      }

      // An interactiveExtract handler already has its job URLs in `links`.
      const jobLinks = uniquePostingUrls(
        handler.parseListPageLinks?.(html, currentUrl) ??
          (handler.interactiveExtract || handler.fetchListLinks ? links : []),
        seenPostings,
      );
      // The API claims the unseen ones in the same call, so a concurrent site
      // worker listing the same job gets nothing back for it.
      const { unseen } = await api.filterLinks(jobLinks);
      precomputedToFetch = unseen.slice(0, config.maxDetailFetches);
      logLinks({
        links: links.length,
        jobLinks: jobLinks.length,
        unseen: unseen.length,
        fetching: precomputedToFetch.length,
      });
      fmt.scraperLinksDebug.log({
        jobLinks,
        toFetch: precomputedToFetch,
        unseenLinks: unseen,
        allLinks: links,
      });
    }

    // Pages fetched in parallel, each parsed into facts and handed to the API.
    const workers = handler.maxFetchWorkers
      ? Math.min(handler.maxFetchWorkers, config.fetchWorkers)
      : config.fetchWorkers;
    const contentOwner = handler.fetchDetailContent ? handler : undefined;
    const detailCb: DetailCallback = async (url, pageText, meta) => {
      // A load that said nothing of the posting: unsubmitted, its link is the next fetch's.
      if (meta.retryReason)
        return void fmt.scraperRetryNextFetch.log({ url, reason: meta.retryReason });
      const facts = factsFromPage(site, url, pageText, meta, contentOwner);
      // Never submitted, so its claim lapses with the run and the next one reads it again.
      const postings = listedPostings(facts, meta.html);
      if (postings) {
        fmt.scraperListPage.log({ url, postings: postings.length });
        listPageLinks.push(...postings);
        return;
      }
      const parse = pageParseOf(parserOf(facts, contentOwner), facts);
      if (parse) {
        parses.push(parse);
        for (const field of parse.missed.filter((f) => parse.required.includes(f))) {
          fmt.scraperWarnFieldNotParsed.log({ handler: parse.handler, field, url: facts.url });
        }
      }
      await submit(facts);
    };

    // By default every detail page uses the LIST handler's profile; an
    // aggregator uses each URL's own. See handlers/CLAUDE.md.
    const fetchDetails = (dh: SiteHandler, urls: string[]): Promise<void> => {
      // The list handler owns this one: only it holds the payload the links
      // came from, whatever board each URL resolves to.
      if (handler.fetchDetailContent) {
        return forEachDetailCached(handler.fetchDetailContent, urls, detailCb);
      }
      if (dh.httpFetchDetail) return forEachDetailHttp(urls, workers, detailCb);
      return forEachPageParallel(
        urls,
        workers,
        site.waitMs ?? 2000,
        detailCb,
        dh.networkIdleTimeoutMs,
        dh.waitForDetailContent ?? waitForDetailContentDefault,
        dh.humanInput,
        dh.skipDetailNetworkIdle,
        dh.clearSessionBeforeFetch,
        dh.detailFetchRetries,
      );
    };

    // One allowance for every dispatch, streamed batches included.
    let fetchBudget = config.maxDetailFetches;
    const takeBudget = (urls: string[]): string[] => {
      const allowed = urls.slice(0, Math.max(0, fetchBudget));
      fetchBudget -= allowed.length;
      return allowed;
    };

    // perDomainDetailFetch groups by matching handler and runs the groups
    // sequentially, so `workers` still bounds total load.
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

    // Claimed only while there is budget to fetch them, so nothing is held for nobody.
    const drainListPages = async (): Promise<void> => {
      while (listPageLinks.length > 0 && fetchBudget > 0) {
        const batch = listPageLinks.splice(0);
        const deduped = uniquePostingUrls(batch, seenPostings);
        const { unseen } = await api.filterLinks(deduped);
        const take = takeBudget(unseen);
        logLinks({
          links: batch.length,
          jobLinks: deduped.length,
          unseen: unseen.length,
          fetching: take.length,
        });
        fmt.scraperLinksDebug.log({
          jobLinks: deduped,
          toFetch: take,
          unseenLinks: unseen,
          allLinks: [],
        });
        await dispatchDetailFetch(take);
      }
    };

    const fetching = (async () => {
      if (!streaming) {
        await dispatchDetailFetch(takeBudget(precomputedToFetch));
        await drainListPages();
        return;
      }
      for await (const batch of linkBatches!) {
        if (fetchBudget <= 0) continue; // keep draining the stream, dispatch nothing
        const deduped = uniquePostingUrls(batch, seenPostings);
        const { unseen } = await api.filterLinks(deduped);
        const take = takeBudget(unseen);
        logLinks({
          links: batch.length,
          jobLinks: deduped.length,
          unseen: unseen.length,
          fetching: take.length,
        });
        // Logged before the empty-batch bail — an all-seen batch is what the
        // dashboard's "seen" view reports. `batch` is already job links.
        fmt.scraperLinksDebug.log({
          jobLinks: deduped,
          toFetch: take,
          unseenLinks: unseen,
          allLinks: [],
        });
        if (unseen.length === 0) continue;
        await dispatchDetailFetch(take);
        await drainListPages();
      }
    })();

    // Included so a sweep failure rejects here; already resolved when not
    // streaming, so the await is free.
    await Promise.all([contentPromise, fetching]);

    if (streaming) {
      const content = await contentPromise;
      landedUrl = content.currentUrl;
      fmt.scraperLanded.log({
        currentUrl: content.currentUrl,
        chars: content.text.length,
        links: content.links.length,
      });
      // Nothing dispatched, so surface the block reason rather than "0 new jobs".
      // With links collected we trust them: the landed page is just where it stopped.
      if (seenPostings.size === 0) {
        const blockedRes = blockedPageResult(
          site,
          handler,
          navUrl,
          content,
          landedUrl,
          content.links.length > 0,
        );
        if (blockedRes) return blockedRes;
      }
    }

    fmt.scraperEntriesSubmitted.log({ siteName: site.name, count: submitted });
    return { site, submitted, landedUrl, linkStats, parses };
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

export async function runAllSites(sites: SiteConfig[]): Promise<FetchResult[]> {
  fs.mkdirSync(config.dataDir, { recursive: true });

  const reachable = await isBrowserReachable();
  if (!reachable) {
    throw new Error(
      'Cannot reach or launch a browser. Install Chrome/Brave or set CHROME_CDP_URL in settings.jsonc.',
    );
  }

  await closeAllTabs();

  // No-op unless SEARCH_PROFILE_COUNT>1. Never the main browser.
  await rotateSearchProfile();

  const enabled = sites.filter((s) => s.enabled);
  if (enabled.length === 0) {
    fmt.scraperNoEnabledSites.log();
    return [];
  }

  try {
    const results: FetchResult[] = [];
    const queue = [...enabled];

    async function worker() {
      while (queue.length > 0) {
        const site = queue.shift()!;
        results.push(await scrapeSite(site));
      }
    }

    const workerCount = Math.min(config.scrapeWorkers, enabled.length);
    await Promise.all(Array.from({ length: workerCount }, worker));
    return results;
  } finally {
    await closeAllTabs();
  }
}
