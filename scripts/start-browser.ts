// The scraper's own launch path (resolveCdpEndpoint: same binary, profile and flags), so the
// logins set up here are exactly what it reuses. The browser belongs to the SeleniumBase
// sidecar, a child of this script, so the script stays in the foreground to hold it open.
import CDP from 'chrome-remote-interface';
import { resolveCdpEndpoint, waitForBrowserClose } from '@postingwatch/fetcher/browser';
import { findBrowserBinary } from '@postingwatch/fetcher/browser-binary';
import { keepSidecarAlive, shutdownSidecar } from '@postingwatch/fetcher/sidecar';
import { config } from '@postingwatch/core/config';

/** `pnpm start-browser [url…]`: each URL in a tab, which is how the dashboard opens a walled board. */
const urls = process.argv.slice(2);
const { host, port } = await resolveCdpEndpoint();
console.log(
  `[start-browser] ${findBrowserBinary() ?? 'browser'} ready at http://${host}:${port} (SeleniumBase)`,
);
console.log(`[start-browser] profile: ${config.chromeUserDataDir}`);
for (const url of urls) {
  console.log(`[start-browser] opening ${url}`);
  await CDP.New({ host, port, url });
}
console.log('[start-browser] log in, then close the browser — Ctrl-C closes it too.');
keepSidecarAlive();
await waitForBrowserClose(host, port);
console.log('[start-browser] browser closed');
await shutdownSidecar();
