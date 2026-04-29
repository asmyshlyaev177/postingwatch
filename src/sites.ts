/**
 * Drives site configs from SITE_URLS in the environment.
 *
 * For each URL:
 *   1. Derive a stable key from the URL (hostname + path slug).
 *   2. If sites/<key>.md does not exist, generate it from the default template.
 *   3. Load the file as a SiteConfig.
 */

import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { config } from './config.js';
import type { SiteConfig } from './types.js';

/** Convert a URL to a safe filesystem key, e.g. "linkedin-com-jobs-search" */
function urlToKey(url: string): string {
  const u = new URL(url);
  const parts = [u.hostname, ...u.pathname.split('/').filter(Boolean)];
  return parts
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Create sites/<key>.md from the default template if it doesn't exist yet. */
function ensureSiteFile(key: string, url: string): void {
  const filePath = path.join(config.sitesDir, `${key}.md`);
  if (fs.existsSync(filePath)) return;

  const name = new URL(url).hostname;
  const content = [
    '---',
    `name: "${name}"`,
    `url: "${url}"`,
    'enabled: true',
    '# CSS selector to scope content sent to the LLM (keeps tokens low)',
    'selector: "body"',
    '# Extra ms to wait after page load (increase for slow SPAs)',
    'waitMs: 2000',
    '---',
  ].join('\n') + '\n';

  fs.writeFileSync(filePath, content);
  console.log(`[sites] Created ${key}.md`);
}

function loadSiteFile(key: string): SiteConfig | null {
  const filePath = path.join(config.sitesDir, `${key}.md`);
  const { data } = matter(fs.readFileSync(filePath, 'utf8'));

  const url = data['url'] as string | undefined;
  if (!url) {
    console.warn(`[sites] Skipping ${key}.md: missing "url" in frontmatter`);
    return null;
  }

  return {
    key,
    name: (data['name'] as string | undefined) ?? key,
    url,
    enabled: data['enabled'] !== false,
    selector: (data['selector'] as string | undefined) ?? 'body',
    waitMs: (data['waitMs'] as number | undefined) ?? 2000,
  };
}

export function loadSiteConfigs(): SiteConfig[] {
  if (config.siteUrls.length === 0) {
    console.warn('[sites] No SITE_URLS configured. Add URLs to .env.');
    return [];
  }

  fs.mkdirSync(config.sitesDir, { recursive: true });

  return config.siteUrls.flatMap((url) => {
    const key = urlToKey(url);
    try {
      ensureSiteFile(key, url);
      const cfg = loadSiteFile(key);
      return cfg ? [cfg] : [];
    } catch (err) {
      console.error(`[sites] Error loading ${key}:`, err);
      return [];
    }
  });
}
