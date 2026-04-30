import fs from 'node:fs';
import * as chrono from 'chrono-node';
import { closeAllTabs, extractPageContent, forEachPage, isBrowserReachable } from './browser.js';
import { classifyJobPage } from './ollama.js';
import { markUrlsSeen, filterUnseenUrls, jobIdKey } from './storage.js';
import { config } from './config.js';
import { DEBUG_LOG, debugLog } from './debug.js';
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

const BOT_TEXT_PHRASES = [
  'checking your browser',
  'just a moment',
  'please wait',
  'ddos protection',
  'verify you are human',
  "prove you're human",
  'are you a robot',
  'i am not a robot',
  'too many requests',
  'rate limit exceeded',
  'suspicious activity detected',
  'access to this page has been denied',
  'enable javascript and cookies',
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
  if (BOT_TEXT_PHRASES.filter((p) => lc.includes(p)).length >= 2) return 'bot';
  if (ERROR_TEXT_PHRASES.some((p) => lc.includes(p))) return 'error';

  return null;
}

// ── URL validation & deduplication ───────────────────────────────────────────

function isSpecificJobUrl(url: string): boolean {
  try {
    const { pathname } = new URL(url);
    const segments = pathname.split('/').filter(Boolean);
    return segments.length >= 1 && /\d{4,}/.test(pathname);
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

function isWithinMaxAge(entry: Entry): boolean {
  if (config.maxAgeDays === 0) return true;
  const days = parseDaysAgo(entry.posted);
  if (days === null) return true; // unknown date — keep
  return days <= config.maxAgeDays;
}

// ── Keyword filtering ─────────────────────────────────────────────────────────

function matchesKeywords(entry: Entry): boolean {
  if (config.keywords.length === 0) return true;
  const kw = config.keywords.map((k) => k.toLowerCase());
  const title = (typeof entry.title === 'string' ? entry.title : '').toLowerCase();
  return kw.some((k) => title.includes(k));
}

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
    const { text, currentUrl, links } = await extractPageContent(
      site.url,
      site.selector,
      site.waitMs,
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
      return { site, newEntries: [], authRequired: true, landedUrl: currentUrl };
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

    // Fetch each detail page: extract title from meta, classify with LLM
    const entries: Entry[] = [];
    const resolvedUrls: string[] = [];
    await forEachPage(toFetch, site.waitMs ?? 2000, async (url, pageText, meta) => {
      if (!pageText && !meta.title) {
        console.warn(`[scraper]   Empty content for ${url}, skipping`);
        return;
      }
      if (!pageTextMatchesKeywords(pageText) && !matchesKeywordsTitle(meta.title)) {
        console.log(`[scraper]   No keywords found in ${url}, skipping`);
        return;
      }

      const effectiveUrl = meta?.resolvedUrl || url;
      if (resolvedUrls.includes(effectiveUrl)) {
        console.log(`[scraper]   Resolved-URL dup skipped: ${effectiveUrl}`);
        return;
      }

      console.log(`[scraper]   Classifying: ${effectiveUrl} — "${meta.title.slice(0, 60)}"`);
      const classification = await classifyJobPage(effectiveUrl, pageText);
      if (!classification?.isJob) {
        console.log(`[scraper]   isJob=false: ${effectiveUrl}`);
        return;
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
    });

    // Mark ALL unseen listing URLs seen (prevents stale backlog across runs).
    // Also mark resolved URLs so cross-site redirects are deduped on subsequent sites.
    markUrlsSeen(unseenLinks);
    markUrlsSeen(resolvedUrls);

    // Age + keyword filter — only matched entries go to notification
    const fresh = entries.filter(isWithinMaxAge);
    const newEntries = fresh.filter(matchesKeywords);
    console.log(
      `[scraper] ${site.name}: ${entries.length} classified → ${fresh.length} within ${config.maxAgeDays}d → ${newEntries.length} match keywords`,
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
    for (const site of enabled) {
      results.push(await scrapeSite(site));
    }
    return results;
  } finally {
    await closeAllTabs();
  }
}
