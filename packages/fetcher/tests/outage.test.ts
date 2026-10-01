import { describe, it, expect } from 'vitest';
import { detectOutage } from '#src/outage.js';

describe('a temporary outage', () => {
  it('is a gateway or availability status, with a body or without', () => {
    expect(detectOutage({ status: 503 })).toBe('HTTP 503');
    expect(detectOutage({ status: 522 })).toBe('HTTP 522');
    // An empty 502 gets Chromium's own error page, which still reports the status (2026-10-02).
    expect(
      detectOutage({ status: 502, navigationError: 'net::ERR_HTTP_RESPONSE_CODE_FAILURE' }),
    ).toBe('HTTP 502');
  });

  it('is a navigation that failed on a network or server that failed this time', () => {
    expect(detectOutage({ status: 0, navigationError: 'net::ERR_NETWORK_CHANGED' })).toBe(
      'ERR_NETWORK_CHANGED',
    );
    // Its error page names DNS_PROBE_POSSIBLE, with no ERR_ code anywhere in its text (2026-10-02).
    expect(detectOutage({ status: 0, navigationError: 'net::ERR_NAME_NOT_RESOLVED' })).toBe(
      'ERR_NAME_NOT_RESOLVED',
    );
  });

  it('is not a page that fails the same way on every fetch', () => {
    expect(detectOutage({ status: 0, navigationError: 'net::ERR_BLOCKED_BY_CLIENT' })).toBeNull();
    expect(
      detectOutage({ status: 404, navigationError: 'net::ERR_HTTP_RESPONSE_CODE_FAILURE' }),
    ).toBeNull();
    expect(detectOutage({ status: 404 })).toBeNull();
  });

  it('is not a page that loaded', () => {
    expect(detectOutage({ status: 200 })).toBeNull();
  });
});
