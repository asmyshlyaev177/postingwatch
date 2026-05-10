import fs from 'node:fs';
import * as chrono from 'chrono-node';
import {
  closeAllTabs,
  extractPageContent,
  forEachPageParallel,
  isBrowserReachable,
} from './browser.js';
import { getHandler } from './handlers/index.js';
import { classifyJobPage } from './ollama.js';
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

    if (segments.length < 2) return false;
    // Numeric ID (e.g. Greenhouse, Lever, UUIDs): 4+ consecutive digits anywhere in path
    if (/\d{4,}/.test(pathname)) return true;
    // Slug-style ID in any segment (not just last — e.g. /jobs/omdz9xhz1u/apply).
    // Requiring at least one digit distinguishes IDs from nav words like "browse"/"notifications".
    return segments.some((seg) => /^[a-z0-9]{5,}$/.test(seg) && /[0-9]/.test(seg));
  } catch {
    return false;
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

    // Filter to specific job URLs, deduplicate aliases, remove already-seen
    const jobLinks = deduplicateJobUrls(links.filter(isSpecificJobUrl));
    const unseenLinks = filterUnseenUrls(jobLinks);
    const toFetch = unseenLinks.slice(0, config.maxDetailFetches);
    console.log(
      `[scraper] ${site.name}: ${links.length} links → ${jobLinks.length} job links → ${unseenLinks.length} unseen → fetching ${toFetch.length}`,
    );

    // Phase 1: fetch all detail pages sequentially (one browser tab)
    type Candidate = {
      url: string;
      pageText: string;
      meta: { title: string; date: string; resolvedUrl: string; botBlocked: boolean };
      effectiveUrl: string;
    };
    const candidates: Candidate[] = [];
    const seenEffective = new Set<string>();

    await forEachPageParallel(
      toFetch,
      config.fetchWorkers,
      site.waitMs ?? 2000,
      async (url, pageText, meta) => {
        if (meta.botBlocked) {
          console.warn(`[scraper]   Bot challenge on ${url}, skipping`);
          return;
        }
        if (!pageText && !meta.title) {
          console.warn(`[scraper]   Empty content for ${url}, skipping`);
          return;
        }
        if (!pageTextMatchesKeywords(pageText) && !matchesKeywordsTitle(meta.title)) {
          console.log(`[scraper]   No keywords found in ${url}, skipping`);
          return;
        }
        if (handler?.shouldSkipDetail?.(pageText)) {
          console.log(`[scraper]   Skipped by handler filter: ${url}`);
          return;
        }

        const effectiveUrl = meta?.resolvedUrl || url;
        if (seenEffective.has(effectiveUrl)) {
          console.log(`[scraper]   Resolved-URL dup skipped: ${effectiveUrl}`);
          return;
        }
        seenEffective.add(effectiveUrl);
        candidates.push({ url, pageText, meta, effectiveUrl });
      },
    );

    // Phase 2: classify candidates one by one
    console.log(`[scraper] ${site.name}: classifying ${candidates.length} pages`);
    const entries: Entry[] = [];
    const resolvedUrls: string[] = [];
    for (const { pageText, meta, effectiveUrl } of candidates) {
      console.log(`[scraper]   Classifying: ${effectiveUrl} — "${meta.title.slice(0, 60)}"`);
      const classification = await classifyJobPage(effectiveUrl, pageText);
      if (!classification?.isJob) {
        console.log(`[scraper]   isJob=false: ${effectiveUrl}`);
        continue;
      }
      const title = meta.title || effectiveUrl;
      const posted = meta.date || undefined;
      resolvedUrls.push(effectiveUrl);
      entries.push({
        title,
        posted,
        id: jobIdKey(effectiveUrl) ?? effectiveUrl,
        url: effectiveUrl,
      });
    }

    // Mark ALL unseen listing URLs seen (prevents stale backlog across runs).
    // Also mark resolved URLs so cross-site redirects are deduped on subsequent sites.
    await markUrlsSeen(unseenLinks);
    await markUrlsSeen(resolvedUrls);

    // Keywords were already checked against full page text before LLM classification,
    // so only the age filter remains here.
    const newEntries = entries.filter((e) => {
      const days = parseDaysAgo(e.posted);
      const pass = days === null || days <= config.maxAgeDays;
      const msg = `[scraper]   age-check: "${String(e.title).slice(0, 50)}" posted="${e.posted ?? ''}" → ${days === null ? 'no date' : `${days}d ago`} → ${pass ? 'keep' : `drop (max ${config.maxAgeDays}d)`}`;
      console.log(msg);
      debugLog(msg);
      return pass;
    });
    console.log(
      `[scraper] ${site.name}: ${entries.length} classified → ${newEntries.length} within ${config.maxAgeDays}d`,
    );

    debugLog(
      `=== ${site.name} — after filters: ${newEntries.length}/${entries.length} entries ===`,
    );
    newEntries.forEach((e) => debugLog(JSON.stringify(e)));

    return { site, newEntries, landedUrl: currentUrl };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[scraper] Error on ${site.name}:`, message);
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
