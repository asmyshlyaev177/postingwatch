// Opens the boards that answer with a login wall, in the scraper's own browser
// and profile, so a session set up here is the one a run reuses.
import 'dotenv/config';
import CDP from 'chrome-remote-interface';
import { loadSiteConfigs } from '@jobbot/fetcher/sites';
import { resolveCdpEndpoint } from '@jobbot/fetcher/browser';
import { keepSidecarAlive } from '@jobbot/fetcher/sidecar';
import { config } from '@jobbot/core/config';

// sites.jsonc is a flat list of URLs with nowhere to mark one, so the hostnames
// live here while the URLs stay in the config — edit one there and this follows.
const LOGIN_HOSTS = ['my.greenhouse.io', 'arc.dev', 'app.welcometothejungle.com'];

const hostOf = (url: string): string => new URL(url).hostname;
const sites = loadSiteConfigs().filter((s) => LOGIN_HOSTS.includes(hostOf(s.url)));

const missing = LOGIN_HOSTS.filter((h) => !sites.some((s) => hostOf(s.url) === h));
if (missing.length > 0) {
  console.warn(`[open-sites] no longer in sites.jsonc, skipped: ${missing.join(', ')}`);
}
if (sites.length === 0) {
  console.error('[open-sites] none of the login boards are configured — nothing to open.');
  process.exit(1);
}

const { host, port } = await resolveCdpEndpoint();
console.log(`[open-sites] browser at http://${host}:${port}`);
console.log(`[open-sites] profile: ${config.chromeUserDataDir}`);

for (const site of sites) {
  console.log(`  opening ${site.url}`);
  await CDP.New({ host, port, url: site.url });
  await new Promise((r) => setTimeout(r, 150));
}

console.log(`[open-sites] ${sites.length} tabs open — log in to each one.`);
console.log('[open-sites] leave this running while you log in — Ctrl-C closes the browser.');
keepSidecarAlive();
