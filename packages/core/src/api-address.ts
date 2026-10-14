// No side effects, so vite.config.ts, the extension and `pnpm start` read it without loading .env.

/** Where `pnpm start` and `pnpm api` listen, and where the fetcher, the dashboard's dev server
 *  and the extension look first. 3001, the old default, is contested (state-in-url's demo). */
export const DEFAULT_API_PORT = 1356;

const LOOPBACK_FOR_WILDCARD: Readonly<Record<string, string>> = {
  '': '127.0.0.1',
  '0.0.0.0': '127.0.0.1',
  '::': '[::1]',
};

/** How a client on this machine reaches an API bound to `host`: a wildcard bind answers on
 *  loopback. Never `localhost`, which may resolve to ::1 while the API holds 127.0.0.1. */
export function getLocalApiUrl(host: string, port: number): string {
  const reachable = LOOPBACK_FOR_WILDCARD[host] ?? (host.includes(':') ? `[${host}]` : host);
  return `http://${reachable}:${port}`;
}

/** True when a PostingWatch API answers at `url`; a closed port or a timeout reads as none. */
export async function isApiAnswering(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}
