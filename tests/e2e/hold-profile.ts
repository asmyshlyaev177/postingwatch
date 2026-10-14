/**
 * Holds a browser open on CHROME_USER_DATA_DIR until killed — what a run that
 * was killed leaves behind. The e2e suite spawns this, then runs a fetch
 * against the same profile; its sidecar takes the browser down on exit.
 */
import { resolveCdpEndpoint } from '@postingwatch/fetcher/browser';

const { host, port } = await resolveCdpEndpoint();
console.log(`HOLDING ${host}:${port}`);
// A bare pending promise does not hold the event loop open — node would unwind
// here and the sidecar would take the browser down with it.
setInterval(() => {}, 1 << 30);
