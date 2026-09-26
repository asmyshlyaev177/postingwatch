import { describe, it, expect, vi } from 'vitest';
import type CDP from 'chrome-remote-interface';
import {
  isBotPage,
  evaluateIsolated,
  EVALUATE_TIMEOUT_MS,
  BOT_PHRASES,
  STRONG_BOT_MARKERS,
} from '#src/anti-bot/bot-bypass.js';

describe('isBotPage', () => {
  it('returns true when two or more weak phrases co-occur (Cloudflare-style)', () => {
    expect(
      isBotPage(
        'Checking your browser before proceeding. Just a moment while we verify you are human.',
      ),
    ).toBe(true);
  });

  it('returns true for the canonical Cloudflare footer (performance + ray id)', () => {
    expect(isBotPage('Performance and security by Cloudflare. Ray ID: 7f5a3c2d1b8e9f0a')).toBe(
      true,
    );
  });

  it('is case-insensitive across both tiers', () => {
    expect(isBotPage('JUST A MOMENT. RAY ID: abc123')).toBe(true);
    expect(isBotPage('[iframe GEO.CAPTCHA-DELIVERY.COM]')).toBe(true);
  });

  it('a single strong marker is enough (DataDome / captcha-delivery host)', () => {
    // pageExtractor surfaces iframe hosts when a page body is hidden behind a
    // cross-origin captcha frame — a single occurrence must trip detection
    // because these pages have empty body text otherwise.
    expect(
      isBotPage('One more step before you proceed...\n[iframe geo.captcha-delivery.com]'),
    ).toBe(true);
    expect(isBotPage('[iframe challenges.cloudflare.com]')).toBe(true);
  });

  it("detects Brave's bot challenge on its own", () => {
    expect(
      isBotPage("Verifying you're not a bot. Quick check before you continue searching."),
    ).toBe(true);
  });

  it('a single weak phrase alone is not enough (false-positive guard)', () => {
    // "too many requests" could appear in a legitimate error description; we
    // require corroboration before declaring a page bot-blocked.
    expect(isBotPage('Too many requests. Please try again later.')).toBe(false);
    expect(isBotPage('Ray ID: abc123def456')).toBe(false);
  });

  it('returns false for empty text', () => {
    expect(isBotPage('')).toBe(false);
  });

  it('returns false for normal job description text', () => {
    const text =
      'We are looking for a Senior React Developer to join our remote-first team. ' +
      'You will work with TypeScript, Next.js and GraphQL.';
    expect(isBotPage(text)).toBe(false);
  });

  it('returns false for generic error pages without bot phrases', () => {
    expect(isBotPage('404 Not Found. The page you requested does not exist.')).toBe(false);
  });

  it('does not false-positive on a "protected by reCAPTCHA" footer disclaimer (Indeed)', () => {
    // Indeed renders this disclaimer on every job-search page next to an
    // invisible reCAPTCHA Enterprise iframe. The page is NOT a bot challenge.
    const indeedFooter =
      'Find your next job on Indeed. ' +
      '500+ remote React Developer jobs. ' +
      'This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply.';
    expect(isBotPage(indeedFooter)).toBe(false);
  });

  it('does not false-positive when an invisible reCAPTCHA iframe host is surfaced', () => {
    // pageExtractor emits `[iframe www.google.com]` when reCAPTCHA Enterprise
    // is embedded — that hostname is generic and must not trigger on its own.
    const text = 'Frontend Engineer role at Acme. Remote in Europe.\n[iframe www.google.com]';
    expect(isBotPage(text)).toBe(false);
  });

  it('still flags a real captcha challenge that does include phrases', () => {
    // A full-page reCAPTCHA/hCaptcha interstitial carries the standard
    // challenge copy, which 2+ matches via BOT_PHRASES catches.
    const text = "Verify you are human to continue. Please prove you're human by clicking below.";
    expect(isBotPage(text)).toBe(true);
  });

  it('phrase lists are non-empty', () => {
    expect(BOT_PHRASES.length).toBeGreaterThan(0);
    expect(STRONG_BOT_MARKERS.length).toBeGreaterThan(0);
  });

  it('all phrases are stored lowercase (matching expects lowercased input)', () => {
    for (const phrase of [...BOT_PHRASES, ...STRONG_BOT_MARKERS]) {
      expect(phrase).toBe(phrase.toLowerCase());
    }
  });
});

describe('evaluateIsolated against a renderer that never answers', () => {
  it('gives up rather than blocking the run forever', async () => {
    // A renderer stuck in a loop answers no CDP call. Poll loops check their
    // deadline between awaits, so one unbounded await stalls the whole fetch —
    // which is exactly how a run hung on a LinkedIn tab stuck loading.
    vi.useFakeTimers();
    try {
      const client = {
        Page: {
          getFrameTree: async () => ({ frameTree: { frame: { id: 'F1' } } }),
          createIsolatedWorld: async () => ({ executionContextId: 7 }),
        },
        Runtime: { evaluate: () => new Promise(() => {}) },
      } as unknown as CDP.Client;

      const pending = evaluateIsolated(client, '1 + 1');
      await vi.advanceTimersByTimeAsync(EVALUATE_TIMEOUT_MS * 2 + 100);

      await expect(pending).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
