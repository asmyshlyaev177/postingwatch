import fs from 'node:fs';
import * as chrono from 'chrono-node';
import {
  closeAllTabs,
  extractPageContent,
  forEachPageParallel,
  isBrowserReachable,
} from './browser.js';
import { getHandler } from './handlers/index.js';
import { classifyJobEligibility, classifyJobPage, classifyJobRelevance } from './ollama.js';
import { markUrlsSeen, filterUnseenUrls, jobIdKey } from './storage.js';
import { config } from './config.js';
import { DEBUG_LOG, debugLog } from './debug.js';
import { BOT_PHRASES } from './bot-bypass.js';
import type { SiteConfig, Entry, SiteResult } from './types.js';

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
 * Returns a human-readable reason if the page is blocked/errored, or null if it looks healthy.
 * 'auth' → login wall (needs manual sign-in)
 * 'bot'  → CAPTCHA / bot check (needs manual action)
 * 'error'→ HTTP error page (4xx / 5xx)
 */
function detectBlockedPage(
  currentUrl: string,
  expectedUrl: string,
  pageText: string,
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

  if (AUTH_TEXT_PHRASES.filter((p) => lc.includes(p)).length >= 2) return 'auth';
  if (BOT_PHRASES.filter((p: string) => lc.includes(p)).length >= 2) return 'bot';
  if (ERROR_TEXT_PHRASES.some((p) => lc.includes(p))) return 'error';

  return null;
}

// ── URL validation & deduplication ───────────────────────────────────────────

function isSpecificJobUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const { pathname } = parsed;
    const segments = pathname.split('/').filter(Boolean);

    // Query-param job IDs: Indeed uses ?jk=HEXID on /rc/clk paths
    const jk = parsed.searchParams.get('jk');
    if (jk && /^[a-z0-9]{8,}$/i.test(jk)) return true;

    if (segments.length === 0) return false;
    // Numeric ID (e.g. Greenhouse, Lever, UUIDs, or startup.jobs slug-NNNNNNN):
    // 4+ consecutive digits anywhere in path
    if (/\d{4,}/.test(pathname)) return true;
    // Slug-style ID in any segment (e.g. /jobs/omdz9xhz1u/apply, or YC's
    // /companies/x/jobs/ycUS52d-full-stack-engineer). Allow hyphens/underscores
    // so mixed-id+slug forms match. Requiring at least one digit distinguishes
    // IDs from nav words like "browse"/"notifications".
    return segments.some((seg) => /^[a-z0-9][a-z0-9_-]{4,}$/i.test(seg) && /[0-9]/.test(seg));
  } catch {
    return false;
  }
}

/**
 * Indeed's listing pages link to /rc/clk?jk=HEXID — a click-tracker that 302s
 * to either the company's own ATS (cross-origin → kills our CDP target) or
 * back to /viewjob?jk=… on indeed.com. Rewrite to /viewjob directly so we
 * stay same-origin and the WebSocket survives.
 */
function normalizeJobUrl(url: string): string {
  try {
    const u = new URL(url);
    if (/(^|\.)indeed\./i.test(u.hostname) && /\/rc\/clk/i.test(u.pathname)) {
      const jk = u.searchParams.get('jk');
      if (jk) return `${u.origin}/viewjob?jk=${jk}`;
    }
    return url;
  } catch {
    return url;
  }
}

/** Within a batch, keep only the first URL per domain+jobId to avoid alias duplicates. */
function deduplicateJobUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  return urls.filter((u) => {
    const key = jobIdKey(u) ?? u;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ── Age filtering ─────────────────────────────────────────────────────────────

/** Returns days since posting, or null if the date cannot be parsed (entry is kept). */
function parseDaysAgo(posted: unknown): number | null {
  if (!posted || typeof posted !== 'string') return null;
  const parsed = chrono.parseDate(posted);
  if (!parsed) return null;
  return Math.floor((Date.now() - parsed.getTime()) / 86_400_000);
}

// ── Keyword filtering ─────────────────────────────────────────────────────────

function pageTextMatchesKeywords(text: string): boolean {
  if (config.keywords.length === 0) return true;
  const lc = text.toLowerCase();
  return config.keywords.some((k) => lc.includes(k.toLowerCase()));
}

function matchesKeywordsTitle(title: string): boolean {
  if (config.keywords.length === 0) return true;
  const lc = title.toLowerCase();
  return config.keywords.some((k) => lc.includes(k.toLowerCase()));
}

// ── Async queue (pipeline Phase 1 → Phase 2) ─────────────────────────────────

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

// ── Per-site scrape ───────────────────────────────────────────────────────────

export async function scrapeSite(site: SiteConfig): Promise<SiteResult> {
  console.log(`[scraper] Checking: ${site.name} (${site.url})`);

  try {
    const handler = getHandler(site.url);
    const { text, currentUrl, links } = await extractPageContent(
      site.url,
      site.selector,
      site.waitMs,
      handler ?? undefined,
    );

    console.log(`[scraper] Landed URL: ${currentUrl}`);
    console.log(`[scraper] Page text length: ${text.length} chars, links: ${links.length}`);

    const blocked = detectBlockedPage(currentUrl, site.url, text);
    if (blocked === 'auth') {
      console.warn(`[scraper] Auth wall on ${site.name} (landed: ${currentUrl})`);
      return { site, newEntries: [], authRequired: true, landedUrl: currentUrl };
    }
    if (blocked === 'bot') {
      console.warn(`[scraper] Bot/CAPTCHA challenge on ${site.name} (landed: ${currentUrl})`);
      return { site, newEntries: [], botBlocked: true, landedUrl: currentUrl };
    }
    if (blocked === 'error') {
      console.warn(`[scraper] Error page on ${site.name} (landed: ${currentUrl})`);
      return { site, newEntries: [], error: `Error page returned for ${site.url}` };
    }

    if (!text) {
      return { site, newEntries: [], error: 'Empty page content' };
    }

    // Handlers with skipDetailFetch return final entries directly — no per-URL
    // detail fetching, no LLM classification. Used for "status only" sites.
    if (handler?.skipDetailFetch) {
      const unseen = filterUnseenUrls(links);
      const entries: Entry[] = unseen.map((u) => ({
        id: jobIdKey(u) ?? u,
        url: u,
        title: handler.entryTitle?.(u) ?? site.name,
      }));
      await markUrlsSeen(unseen);
      console.log(
        `[scraper] ${site.name}: ${links.length} links → ${unseen.length} unseen (status-only)`,
      );
      return { site, newEntries: entries, landedUrl: currentUrl };
    }

    // Filter to specific job URLs, deduplicate aliases, remove already-seen
    const jobLinks = deduplicateJobUrls(links.filter(isSpecificJobUrl).map(normalizeJobUrl));
    const unseenLinks = filterUnseenUrls(jobLinks);
    const toFetch = unseenLinks.slice(0, config.maxDetailFetches);
    console.log(
      `[scraper] ${site.name}: ${links.length} links → ${jobLinks.length} job links → ${unseenLinks.length} unseen → fetching ${toFetch.length}`,
    );
    debugLog(
      `--- ${site.name} — fetching ${toFetch.length}/${unseenLinks.length} unseen (of ${jobLinks.length} job links from ${links.length} total) ---`,
    );
    jobLinks.forEach((u) => {
      const seen = !unseenLinks.includes(u);
      const fetched = toFetch.includes(u);
      const tag = fetched ? 'candidate' : seen ? 'seen' : 'over-limit';
      debugLog(`  ${tag}: ${u}`);
    });
    if (jobLinks.length === 0 && links.length > 0) {
      debugLog(`  no job links matched — listing all ${links.length} raw links:`);
      links.forEach((u) => debugLog(`    rejected: ${u}`));
    }
    type Candidate = {
      pageText: string;
      meta: { title: string; date: string; resolvedUrl: string; botBlocked: boolean; html: string };
      effectiveUrl: string;
    };
    const queue = new AsyncQueue<Candidate>();
    const seenEffective = new Set<string>();

    // Phase 1: fetch pages in parallel, push candidates into the queue as they arrive
    const phase1 = forEachPageParallel(
      toFetch,
      config.fetchWorkers,
      site.waitMs ?? 2000,
      async (url, pageText, meta) => {
        const drop = (reason: string, extra = '') => {
          const msg = `[scraper]   drop[${reason}] ${url}${extra ? ` — ${extra}` : ''}`;
          if (reason === 'bot-challenge' || reason === 'empty-page-text') console.warn(msg);
          else console.log(msg);
          debugLog(msg);
        };
        if (meta.botBlocked) return drop('bot-challenge');
        if (!pageText) return drop('empty-page-text');
        if (!pageTextMatchesKeywords(pageText) && !matchesKeywordsTitle(meta.title)) {
          return drop('no-keywords', `title="${meta.title.slice(0, 60)}"`);
        }
        if (handler?.shouldSkipDetail?.(meta.html ?? '')) {
          return drop('handler-filter');
        }
        const effectiveUrl = meta?.resolvedUrl || url;
        if (seenEffective.has(effectiveUrl)) {
          return drop('resolved-url-dup', `→ ${effectiveUrl}`);
        }
        seenEffective.add(effectiveUrl);
        queue.push({ pageText, meta, effectiveUrl });
      },
    ).then(() => queue.close());

    // Phase 2: isJob → age → isRelevant — starts immediately as Phase 1 produces candidates
    const newEntries: Entry[] = [];
    const resolvedUrls: string[] = [];
    const phase2 = (async () => {
      for await (const { pageText, meta, effectiveUrl } of queue) {
        console.log(`[scraper]   Classifying: ${effectiveUrl} — "${meta.title.slice(0, 60)}"`);

        const classification = await classifyJobPage(effectiveUrl, pageText);
        if (!classification?.isJob) {
          const msg = `[scraper]   drop[isJob=false] ${effectiveUrl}`;
          console.log(msg);
          debugLog(msg);
          continue;
        }

        const days = parseDaysAgo(meta.date);
        const ageOk = days === null || days <= config.maxAgeDays;
        const ageMsg = ageOk
          ? `[scraper]   age-check: ${effectiveUrl} posted="${meta.date ?? ''}" → ${days === null ? 'no date' : `${days}d ago`} → keep`
          : `[scraper]   drop[age>${config.maxAgeDays}d] ${effectiveUrl} posted="${meta.date ?? ''}" → ${days}d ago`;
        console.log(ageMsg);
        debugLog(ageMsg);
        if (!ageOk) continue;

        const relevance = await classifyJobRelevance(effectiveUrl, pageText);
        if (!relevance?.isRelevant) {
          const msg = `[scraper]   drop[isRelevant=false] ${effectiveUrl}`;
          console.log(msg);
          debugLog(msg);
          continue;
        }

        const eligibility = await classifyJobEligibility(effectiveUrl, pageText);
        if (eligibility?.requiresUsEligibility) {
          const msg = `[scraper]   drop[requiresUsEligibility=true] ${effectiveUrl}`;
          console.log(msg);
          debugLog(msg);
          continue;
        }

        const title = meta.title || effectiveUrl;
        resolvedUrls.push(effectiveUrl);
        newEntries.push({
          title,
          posted: meta.date || undefined,
          id: jobIdKey(effectiveUrl) ?? effectiveUrl,
          url: effectiveUrl,
        });
      }
    })();

    await Promise.all([phase1, phase2]);

    // Mark ALL unseen listing URLs seen (prevents stale backlog across runs).
    // Also mark resolved URLs so cross-site redirects are deduped on subsequent sites.
    await markUrlsSeen(unseenLinks);
    await markUrlsSeen(resolvedUrls);

    console.log(`[scraper] ${site.name}: ${newEntries.length} entries kept`);
    debugLog(`=== ${site.name} — after filters: ${newEntries.length} entries ===`);
    newEntries.forEach((e) => debugLog(JSON.stringify(e)));
    debugLog('─'.repeat(80));
    debugLog('');

    return { site, newEntries, landedUrl: currentUrl };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[scraper] Error on ${site.name}:`, message);
    debugLog(`!!! ${site.name} — error: ${message}`);
    debugLog('─'.repeat(80));
    debugLog('');
    return { site, newEntries: [], error: message };
  }
}

// ── Run all ───────────────────────────────────────────────────────────────────

export async function runAllSites(sites: SiteConfig[]): Promise<SiteResult[]> {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(DEBUG_LOG, '');

  const reachable = await isBrowserReachable();
  if (!reachable) {
    throw new Error(
      'Cannot reach or launch a browser. ' + 'Install Chrome/Brave or set CHROME_CDP_URL in .env.',
    );
  }

  await closeAllTabs();

  const enabled = sites.filter((s) => s.enabled);
  if (enabled.length === 0) {
    console.log('[scraper] No enabled sites.');
    return [];
  }

  try {
    const results: SiteResult[] = [];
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
