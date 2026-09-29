// Reuses resolveCdpEndpoint(), so this is the scraper's own launch path —
// identical binary, profile and flags — and the logins you set up here are
// exactly what it reuses. The browser belongs to the SeleniumBase sidecar, which
// is a child of this script, so it has to stay in the foreground to hold it open.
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
