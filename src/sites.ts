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

/** Load overrides from sites/<key>.md if it exists, otherwise return null. */
function loadSiteOverrides(key: string): Partial<SiteConfig> | null {
  const filePath = path.join(config.sitesDir, `${key}.md`);
  if (!fs.existsSync(filePath)) return null;
  const { data } = matter(fs.readFileSync(filePath, 'utf8'));
  return {
    name: data['name'] as string | undefined,
    enabled: data['enabled'] as boolean | undefined,
    selector: data['selector'] as string | undefined,
    waitMs: data['waitMs'] as number | undefined,
  };
}

export function loadSiteConfigs(): SiteConfig[] {
  if (config.siteUrls.length === 0) {
    console.warn('[sites] No SITE_URLS configured. Add URLs to .env.');
    return [];
  }

  return config.siteUrls.flatMap((url) => {
    const key = urlToKey(url);
    try {
      const overrides = loadSiteOverrides(key);
      return [{
        key,
        name: overrides?.name ?? new URL(url).hostname,
        url,
        enabled: overrides?.enabled ?? true,
        selector: overrides?.selector ?? 'body',
        waitMs: overrides?.waitMs ?? 2000,
      }];
    } catch (err) {
      console.error(`[sites] Error loading ${key}:`, err);
      return [];
    }
  });
}
