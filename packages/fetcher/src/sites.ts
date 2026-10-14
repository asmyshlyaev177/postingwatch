import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { getSiteLines, isWebAddress } from '@postingwatch/core/job-site-lines';
import type { SiteConfig } from '@postingwatch/core/types';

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
  const lines = getSiteLines(config.jobSites);
  // A hand edit to settings.jsonc, or JOB_SITES set in the shell, never met the check a save applies.
  for (const line of lines.filter((l) => !isWebAddress(l.text))) {
    log(`[sites] Skipped line ${line.number}, not a web address: ${line.text}`, 'warn');
  }
  const urls = lines.filter((l) => isWebAddress(l.text)).map((l) => l.text);

  if (urls.length === 0) {
    log('[sites] No job sites configured. Add them under Settings in the dashboard.', 'warn');
    return [];
  }

  return urls.map((url) => ({
    key: urlToKey(url),
    name: new URL(url).hostname,
    url,
    enabled: true,
    selector: 'body',
    waitMs: 2000,
  }));
}
