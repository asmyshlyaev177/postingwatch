import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseJsonc } from 'jsonc-parser';
import { config } from './config.js';
import type { SiteConfig } from './types.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SITES_FILE = path.resolve(root, 'sites.jsonc');

function loadUrls(): string[] {
  if (fs.existsSync(SITES_FILE)) {
    try {
      const raw = parseJsonc(fs.readFileSync(SITES_FILE, 'utf8')) as unknown;
      if (Array.isArray(raw)) {
        const urls = raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
        if (urls.length > 0) return urls;
      }
    } catch (err) {
      console.error('[sites] Failed to parse sites.json:', err);
    }
  }
  return config.siteUrls;
}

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

export function loadSiteConfigs(): SiteConfig[] {
  const urls = loadUrls();

  if (urls.length === 0) {
    console.warn('[sites] No URLs configured. Add them to sites.json or SITE_URLS in .env.');
    return [];
  }

  return urls.flatMap((url) => {
    try {
      return [
        {
          key: urlToKey(url),
          name: new URL(url).hostname,
          url,
          enabled: true,
          selector: 'body',
          waitMs: 2000,
        },
      ];
    } catch (err) {
      console.error(`[sites] Invalid URL "${url}":`, err);
      return [];
    }
  });
}
