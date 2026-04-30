import { config } from './config.js';
import type { SiteConfig } from './types.js';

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
  if (config.siteUrls.length === 0) {
    console.warn('[sites] No SITE_URLS configured. Add URLs to .env.');
    return [];
  }

  return config.siteUrls.flatMap((url) => {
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
      console.error(`[sites] Error parsing URL ${url}:`, err);
      return [];
    }
  });
}
