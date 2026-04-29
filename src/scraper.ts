import { extractPageContent, fetchInTempTab, isBrowserReachable } from './browser.js';
import { extractEntries, extractDetailDescription } from './ollama.js';
import { filterAndPersistNew } from './storage.js';
import type { SiteConfig, Entry, SiteResult } from './types.js';

// ── Auth-wall detection ───────────────────────────────────────────────────────

const AUTH_URL_PATTERNS = [
  /\/login/i, /\/log[-_]?in/i,
  /\/signin/i, /\/sign[-_]in/i,
  /\/auth/i, /\/authenticate/i,
  /\/session/i, /\/sso/i,
  /\/users\/sign/i,                      // Greenhouse: /users/sign_in
  /\/account\/login/i,
  /accounts\.google\.com/i,
  /login\.microsoftonline\.com/i,
  /login\.live\.com/i,
];

const AUTH_TEXT_PHRASES = [
  'sign in to', 'log in to', 'please sign in', 'please log in',
  'enter your password', 'enter your email', 'enter your email address',
  'authentication required', 'you must be logged in', 'access denied',
  'join to apply', 'create an account to', 'register to view',
  'send security code', 'send magic link',
];

function detectAuthWall(currentUrl: string, expectedUrl: string, pageText: string): boolean {
  try {
    const cur = new URL(currentUrl);
    const exp = new URL(expectedUrl);

    // Different domain entirely → SSO redirect
    if (cur.origin !== exp.origin) return true;

    // Same domain but redirected to a different path that looks like a login route
    if (cur.pathname !== exp.pathname && AUTH_URL_PATTERNS.some((p) => p.test(currentUrl))) {
      return true;
    }
  } catch {
    // malformed URL — fall through to text check
  }

  // Text-based fallback: page content looks like a login wall (1 hit is enough
  // when combined with a URL path change, 2 required if URL looked fine)
  const lc = pageText.toLowerCase();
  const hits = AUTH_TEXT_PHRASES.filter((phrase) => lc.includes(phrase));
  return hits.length >= 2;
}

// ── URL validation ────────────────────────────────────────────────────────────

function isSpecificJobUrl(url: string): boolean {
  try {
    const { pathname } = new URL(url);
    const segments = pathname.split('/').filter(Boolean);
    return segments.length >= 2 && /\d{4,}/.test(pathname);
  } catch {
    return false;
  }
}

function clearGenericUrls(entries: Entry[]): void {
  for (const entry of entries) {
    if (entry.url && !isSpecificJobUrl(entry.url)) {
      console.warn(`[scraper] Ignoring non-specific URL for "${entry.id}": ${entry.url}`);
      delete entry.url;
    }
  }
}

// ── Detail-page enrichment ────────────────────────────────────────────────────

async function enrichWithDescriptions(entries: Entry[], site: SiteConfig): Promise<void> {
  for (const entry of entries) {
    if (typeof entry.url !== 'string' || !entry.url) continue;
    try {
      console.log(`[scraper]   Fetching detail: ${entry.url}`);
      const { text } = await fetchInTempTab(entry.url, 'body', site.waitMs);
      if (text) {
        const description = await extractDetailDescription(text);
        if (description) entry.description = description;
      }
    } catch (err) {
      console.warn(
        `[scraper]   Could not fetch detail for ${entry.id}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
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
    console.log(`[scraper] Page text preview:\n---\n${text.slice(0, 600)}\n---`);

    if (detectAuthWall(currentUrl, site.url, text)) {
      console.warn(`[scraper] Auth wall detected on ${site.name} (landed: ${currentUrl})`);
      return { site, newEntries: [], authRequired: true, landedUrl: currentUrl };
    }

    if (!text) {
      return { site, newEntries: [], error: 'Empty page content' };
    }

    const entries = await extractEntries(text, site.instructions, links);
    clearGenericUrls(entries);
    console.log(`[scraper] ${site.name}: ${entries.length} entries found by LLM`);

    const newEntries = filterAndPersistNew(site.key, entries);
    console.log(`[scraper] ${site.name}: ${newEntries.length} new entries`);

    if (newEntries.length > 0) {
      await enrichWithDescriptions(newEntries, site);
    }

    return { site, newEntries, landedUrl: currentUrl };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[scraper] Error on ${site.name}:`, message);
    return { site, newEntries: [], error: message };
  }
}

// ── Run all ───────────────────────────────────────────────────────────────────

export async function runAllSites(sites: SiteConfig[]): Promise<SiteResult[]> {
  const reachable = await isBrowserReachable();
  if (!reachable) {
    throw new Error(
      'Cannot reach or launch a browser. ' +
      'Install Chrome/Brave or set CHROME_CDP_URL in .env.',
    );
  }

  const enabled = sites.filter((s) => s.enabled);
  if (enabled.length === 0) {
    console.log('[scraper] No enabled sites.');
    return [];
  }

  const results: SiteResult[] = [];
  for (const site of enabled) {
    results.push(await scrapeSite(site));
  }
  return results;
}
