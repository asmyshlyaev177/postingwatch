// A gateway or origin that failed this time: Greenhouse answered 502 and 503 through its
// outages of 2026-09-21 and 09-30, and Cloudflare's 520-524 say an origin did not answer.
const OUTAGE_STATUSES = new Set([502, 503, 504, 520, 521, 522, 523, 524]);

// Chromium's codes for a network or server that failed this time. ERR_BLOCKED_BY_CLIENT is
// not one: Brave's own Shields refuse that page on every fetch.
const TRANSIENT_NET_ERRORS = new Set([
  'ERR_NETWORK_CHANGED',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NAME_RESOLUTION_FAILED',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_CONNECTION_REFUSED',
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_ABORTED',
  'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_TIMED_OUT',
  'ERR_EMPTY_RESPONSE',
]);

/** What a load says about the server rather than the posting. */
export interface LoadOutcome {
  /** HTTP status of the landed document, 0 when none arrived. */
  status: number;
  /** Chromium's reason the navigation failed (`net::ERR_…`), when it did. */
  navigationError?: string;
}

/** What makes a load a temporary outage rather than the posting, or null. */
export function detectOutage({ status, navigationError = '' }: LoadOutcome): string | null {
  if (OUTAGE_STATUSES.has(status)) return `HTTP ${status}`;
  // The navigation's own error, not its page: Chromium's page for a DNS failure says DNS_PROBE_*.
  const code = navigationError.replace(/^net::/, '');
  return TRANSIENT_NET_ERRORS.has(code) ? code : null;
}
