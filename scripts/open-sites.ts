// Opens the boards that answer with a login wall, in the scraper's own browser
// and profile, so a session set up here is the one a run reuses.
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import CDP from 'chrome-remote-interface';
import { loadSiteConfigs } from '@jobbot/fetcher/sites';
import { resolveCdpEndpoint } from '@jobbot/fetcher/browser';
import { keepSidecarAlive } from '@jobbot/fetcher/sidecar';
import { config } from '@jobbot/core/config';
import type { SiteConfig } from '@jobbot/core/types';

// sites.jsonc is a flat list of URLs with nowhere to mark one, so the hostnames
// live here while the URLs stay in the config — edit one there and this follows.
const LOGIN_HOSTS = [
  'my.greenhouse.io',
  'arc.dev',
  'app.welcometothejungle.com',
  'www.workatastartup.com',
  'www.indeed.com',
];

const hostOf = (url: string): string => new URL(url).hostname;

/** One tab per login board, however many of its searches are configured: one login covers them all. */
export function loginTabs(sites: SiteConfig[]): { tabs: SiteConfig[]; missing: string[] } {
  const tabs = LOGIN_HOSTS.flatMap((host) => sites.find((s) => hostOf(s.url) === host) ?? []);
  const missing = LOGIN_HOSTS.filter((host) => !tabs.some((s) => hostOf(s.url) === host));
  return { tabs, missing };
}

async function main(): Promise<void> {
  const { tabs, missing } = loginTabs(loadSiteConfigs());
  if (missing.length > 0) {
    console.warn(`[open-sites] no longer in sites.jsonc, skipped: ${missing.join(', ')}`);
  }
  if (tabs.length === 0) {
    console.error('[open-sites] none of the login boards are configured — nothing to open.');
    process.exit(1);
  }

  const { host, port } = await resolveCdpEndpoint();
  console.log(`[open-sites] browser at http://${host}:${port}`);
  console.log(`[open-sites] profile: ${config.chromeUserDataDir}`);

  for (const site of tabs) {
    console.log(`  opening ${site.url}`);
    await CDP.New({ host, port, url: site.url });
    await new Promise((r) => setTimeout(r, 150));
  }

  console.log(`[open-sites] ${tabs.length} tabs open — log in to each one.`);
  console.log('[open-sites] leave this running while you log in — Ctrl-C closes the browser.');
  keepSidecarAlive();
}

// Only when run: a test imports loginTabs, and the body launches the scraper's browser.
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
