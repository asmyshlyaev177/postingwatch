import fs from 'node:fs';
import path from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import { repoRoot, resolveFromRoot } from '@jobbot/core/config';
import { log } from '@jobbot/core/debug';
import type { SiteConfig } from '@jobbot/core/types';

const SITES_FILE = process.env.SITES_FILE
  ? resolveFromRoot(process.env.SITES_FILE)
  : path.resolve(repoRoot, 'sites.jsonc');

function loadUrls(): string[] {
  if (!fs.existsSync(SITES_FILE)) return [];
  try {
    const raw = parseJsonc(fs.readFileSync(SITES_FILE, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  } catch (err) {
    log(
      `[sites] Failed to parse ${SITES_FILE}: ${err instanceof Error ? err.message : String(err)}`,
      'error',
    );
    return [];
  }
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
    log(`[sites] No URLs configured. Add them to ${SITES_FILE}.`, 'warn');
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
      log(
        `[sites] Invalid URL "${url}": ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
      return [];
    }
  });
}
