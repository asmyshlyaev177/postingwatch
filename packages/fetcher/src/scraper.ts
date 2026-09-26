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
import { waitForDetailContentDefault } from './handlers/wait-content.js';
import { jobUrlFromApplyForm } from './handlers/apply-form.js';
import { isBotPage } from './anti-bot/bot-bypass.js';
import * as api from './client.js';
import { fetchPageHttp } from './http-page.js';
import { config } from '@jobbot/core/config';
import { log, logEvent, withSite } from '@jobbot/core/debug';
import * as fmt from '@jobbot/core/log-formats';
import { canonicalUrl } from '@jobbot/core/url';
import type { JobFacts, SiteConfig } from '@jobbot/core/types';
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
 * 'auth' login wall, 'bot' CAPTCHA, 'error' a 4xx/5xx page.
 */
function detectBlockedPage(
  currentUrl: string,
  expectedUrl: string,
  pageText: string,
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
  if (isBotPage(pageText)) return 'bot';
  if (textChecks && ERROR_TEXT_PHRASES.some((p) => lc.includes(p))) return 'error';

  return null;
}

// ── URL deduplication ─────────────────────────────────────────────────────────

/** The first URL per canonical form, the key the API records under; `seen` carries across batches. */
function deduplicateJobUrls(urls: string[], seen = new Set<string>()): string[] {
  return urls.filter((u) => {
    const key = canonicalUrl(u);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
        const { text, html, resolvedUrl } = await fetchPageHttp(url);
        log(`[scraper] httpFetch ${url} → ${text.length} chars`);
        const cont = await callback(url, text, {
          title: '',
          date: '',
          resolvedUrl,
          botBlocked: false,
          html,
        });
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
        botBlocked: false,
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
  botBlocked: boolean;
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
  currentUrl: string,
  text: string,
  landedUrl: string,
  trustHandlerLinks: boolean,
): FetchResult | null {
  // Wins outright: it catches silent login-wall redirects the generic
  // heuristics miss.
  if (handler.isAuthRedirect?.(currentUrl, navUrl)) {
    fmt.scraperAuthWall.log({ siteName: site.name, currentUrl, check: 'handler redirect check' });
    return { site, submitted: 0, authRequired: true, landedUrl };
  }
  const blocked = detectBlockedPage(currentUrl, navUrl, text, !handler.skipTextBlockCheck);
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
  if (meta.botBlocked) facts.botBlocked = true;
  if (meta.networkIdleTimedOut) facts.networkIdleTimedOut = true;
  if (meta.botBlocked || !pageText) return facts;

  const handler = contentOwner ?? getHandler(effectiveUrl);
  const html = meta.html ?? '';
  if (handler.parseWorkType !== undefined) {
    const workType = handler.parseWorkType(html);
    if (workType === null) {
      fmt.scraperWarnWorkTypeNotParsed.log({
        url: listedUrl,
        htmlLen: html.length,
        hasDetailsRow: html.includes('detailsRow'),
        hasAboutContainer: html.includes('aboutContainer'),
      });
    } else {
      facts.workType = workType;
    }
    if (handler.workTypeSkipUnknown) facts.workTypeSkipUnknown = true;
  }
  if (handler.parseLocation !== undefined) {
    const location = handler.parseLocation(html);
    if (location === null) fmt.scraperWarnLocationNotParsed.log({ url: listedUrl });
    else facts.location = location;
  }
  const skipReason = handler.shouldSkipDetail?.(html);
  if (skipReason) facts.skipReason = skipReason;

  const parsed = handler.parseDetailPage?.(html, effectiveUrl);
  if (handler.parseDetailPage && !parsed?.description) {
    fmt.scraperWarnDescriptionNotParsed.log({
      siteName: site.name,
      url: effectiveUrl,
      htmlLen: html.length,
      hasDetailsRow: html.includes('detailsRow'),
      hasAboutContainer: html.includes('aboutContainer'),
    });
  }
  const title = parsed?.title || meta.title;
  if (title) facts.title = title;
  if (parsed?.company) facts.company = parsed.company;
  else fmt.scraperWarnCompanyNotParsed.log({ url: effectiveUrl });
  const posted = parsed?.date || meta.date;
  if (posted) facts.posted = posted;
  if (parsed?.description) facts.description = parsed.description;
  return facts;
}

// ── Per-site fetch ────────────────────────────────────────────────────────────

// Concurrent sites share one log file, so withSite tags each record rather than
// leaving readers to infer the site from the most recent "Checking:" line.
export function scrapeSite(site: SiteConfig): Promise<FetchResult> {
  return withSite(site.name, () => scrapeSiteInner(site));
}

async function scrapeSiteInner(site: SiteConfig): Promise<FetchResult> {
  fmt.scraperChecking.log({ siteName: site.name, url: site.url });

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
          .then((links) => ({ text: 'api', html: '', currentUrl: navUrl, links }))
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
      const { text, html, currentUrl, links } = await contentPromise;
      landedUrl = currentUrl;
      fmt.scraperLanded.log({ currentUrl, chars: text.length, links: links.length });

      const trustHandlerLinks =
        !!(handler.interactiveExtract || handler.fetchListLinks) && links.length > 0;
      const blockedRes = blockedPageResult(
        site,
        handler,
        navUrl,
        currentUrl,
        text,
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
      const jobLinks = deduplicateJobUrls(
        handler.parseListPageLinks?.(html, currentUrl) ??
          (handler.interactiveExtract || handler.fetchListLinks ? links : []),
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
    // A retried apply form is fetched at the posting URL but reserved under the
    // form URL; the submission has to carry the reserved one.
    const listedUrlOf = new Map<string, string>();
    const detailCb: DetailCallback = async (url, pageText, meta) => {
      const listedUrl = listedUrlOf.get(url) ?? url;
      await submit(factsFromPage(site, listedUrl, pageText, meta, contentOwner));
    };

    // By default every detail page uses the LIST handler's profile; an
    // aggregator uses each URL's own. See handlers/CLAUDE.md.
    const fetchDetails = (dh: SiteHandler, urls: string[], cb: DetailCallback): Promise<void> => {
      // The list handler owns this one: only it holds the payload the links
      // came from, whatever board each URL resolves to.
      if (handler.fetchDetailContent) {
        return forEachDetailCached(handler.fetchDetailContent, urls, cb);
      }
      if (dh.httpFetchDetail) return forEachDetailHttp(urls, workers, cb);
      return forEachPageParallel(
        urls,
        workers,
        site.waitMs ?? 2000,
        cb,
        dh.networkIdleTimeoutMs,
        dh.waitForDetailContent ?? waitForDetailContentDefault,
        dh.humanInput,
        dh.skipDetailNetworkIdle,
        dh.clearSessionBeforeFetch,
        dh.detailFetchRetries,
      );
    };

    // One allowance for every dispatch, retries included.
    let fetchBudget = config.maxDetailFetches;
    const takeBudget = (urls: string[]): string[] => {
      const allowed = urls.slice(0, Math.max(0, fetchBudget));
      fetchBudget -= allowed.length;
      return allowed;
    };

    // An apply form renders empty without a session. Recovering here rather than
    // rewriting links up front leaves genuine /apply postings untouched.
    const runDetailFetch = async (dh: SiteHandler, urls: string[]): Promise<void> => {
      if (urls.length === 0) return;
      const forms: Array<{ url: string; posting: string }> = [];
      const recoverEmpty: DetailCallback = async (url, pageText, meta) => {
        if (!pageText) {
          const posting = (dh.jobUrlFromApplyForm ?? jobUrlFromApplyForm)(url);
          if (posting) {
            forms.push({ url, posting });
            return;
          }
        }
        return detailCb(url, pageText, meta);
      };

      await fetchDetails(dh, urls, recoverEmpty);
      if (forms.length === 0) return;

      // Logged after the budget call, so no line claims a retry that never ran.
      const postings = takeBudget(forms.map((f) => f.posting));
      for (const { url, posting } of forms.slice(0, postings.length)) {
        fmt.scraperRetryApplyForm.log({ url, posting });
        listedUrlOf.set(posting, url);
      }
      // Over budget: submitted empty, so the classifier records the drop.
      for (const { url } of forms.slice(postings.length)) {
        await submit({ url, site: site.name, text: '' });
      }
      // detailCb, not recoverEmpty — one pass, so this cannot recurse.
      if (postings.length > 0) await fetchDetails(dh, postings, detailCb);
    };

    // perDomainDetailFetch groups by matching handler and runs the groups
    // sequentially, so `workers` still bounds total load.
    const dispatchDetailFetch = async (urls: string[]) => {
      if (!handler.perDomainDetailFetch) {
        await runDetailFetch(handler, urls);
        return;
      }
      const fetchGroups = new Map<SiteHandler, string[]>();
      for (const url of urls) {
        const dh = getHandler(url);
        (fetchGroups.get(dh) ?? fetchGroups.set(dh, []).get(dh)!).push(url);
      }
      for (const [dh, groupUrls] of fetchGroups) await runDetailFetch(dh, groupUrls);
    };

    const streamSeen = new Set<string>();
    const fetching = (async () => {
      if (!streaming) {
        await dispatchDetailFetch(takeBudget(precomputedToFetch));
        return;
      }
      for await (const batch of linkBatches!) {
        if (fetchBudget <= 0) continue; // keep draining the stream, dispatch nothing
        const deduped = deduplicateJobUrls(batch, streamSeen);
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
      if (streamSeen.size === 0) {
        const blockedRes = blockedPageResult(
          site,
          handler,
          navUrl,
          content.currentUrl,
          content.text,
          landedUrl,
          content.links.length > 0,
        );
        if (blockedRes) return blockedRes;
      }
    }

    fmt.scraperEntriesSubmitted.log({ siteName: site.name, count: submitted });
    return { site, submitted, landedUrl, linkStats };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    fmt.scraperSiteError.log({ siteName: site.name, message });
    if (/WebSocket is not open|readyState 3|Target closed|server response: 5\d\d/i.test(message)) {
      clearCdpEndpointCache();
    }
    return { site, submitted: 0, error: message };
  }
}

// ── Run all ───────────────────────────────────────────────────────────────────

export async function runAllSites(sites: SiteConfig[]): Promise<FetchResult[]> {
  fs.mkdirSync(config.dataDir, { recursive: true });

  const reachable = await isBrowserReachable();
  if (!reachable) {
    throw new Error(
      'Cannot reach or launch a browser. ' + 'Install Chrome/Brave or set CHROME_CDP_URL in .env.',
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
