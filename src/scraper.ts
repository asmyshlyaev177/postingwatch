import { extractPageContent, fetchInTempTab, isBrowserReachable } from './browser.js';
import { extractEntries, extractDetailDescription } from './ollama.js';
import { filterAndPersistNew } from './storage.js';
import type { SiteConfig, Entry, SiteResult } from './types.js';

/**
 * For each new entry that has a `url`, open it in a temporary tab and
 * ask Ollama to extract the full job description from the detail page.
 * Adds a `description` field to the entry in-place.
 */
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
      console.warn(`[scraper]   Could not fetch detail for ${entry.id}:`, err instanceof Error ? err.message : err);
    }
  }
}

export async function scrapeSite(site: SiteConfig): Promise<SiteResult> {
  console.log(`[scraper] Checking: ${site.name} (${site.url})`);

  try {
    const { text } = await extractPageContent(site.url, site.selector, site.waitMs);

    if (!text) {
      return { site, newEntries: [], error: 'Empty page content' };
    }

    const entries = await extractEntries(text, site.instructions);
    console.log(`[scraper] ${site.name}: ${entries.length} entries found by LLM`);

    const newEntries = filterAndPersistNew(site.key, entries);
    console.log(`[scraper] ${site.name}: ${newEntries.length} new entries`);

    if (newEntries.length > 0) {
      await enrichWithDescriptions(newEntries, site);
    }

    return { site, newEntries };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[scraper] Error on ${site.name}:`, message);
    return { site, newEntries: [], error: message };
  }
}

export async function runAllSites(sites: SiteConfig[]): Promise<SiteResult[]> {
  const reachable = await isBrowserReachable();
  if (!reachable) {
    throw new Error(
      'Cannot reach browser CDP endpoint. ' +
      'Start Chrome/Brave with: --remote-debugging-port=9222',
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
