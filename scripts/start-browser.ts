// The scraper's own launch path (resolveCdpEndpoint: same binary, profile and flags), so the
// logins set up here are exactly what it reuses. The browser belongs to the SeleniumBase
// sidecar, a child of this script, so the script stays in the foreground to hold it open.
import { resolveCdpEndpoint } from '@jobbot/fetcher/browser';
import { findBrowserBinary } from '@jobbot/fetcher/browser-binary';
import { keepSidecarAlive } from '@jobbot/fetcher/sidecar';
import { config } from '@jobbot/core/config';

const { host, port } = await resolveCdpEndpoint();
console.log(
  `[start-browser] ${findBrowserBinary() ?? 'browser'} ready at http://${host}:${port} (SeleniumBase)`,
);
console.log(`[start-browser] profile: ${config.chromeUserDataDir}`);
console.log('[start-browser] leave this running while you log in — Ctrl-C closes the browser.');
keepSidecarAlive();
