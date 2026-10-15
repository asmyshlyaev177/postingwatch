/**
 * When a loaded page is ready to read: network idle, DOM quiet, a warm-up
 * scroll, and the per-phase budgets a detail fetch is bounded by.
 */

import type CDP from 'chrome-remote-interface';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { withTimeout } from '@postingwatch/core/utils';
import { humanScroll } from './anti-bot/human-input.js';
import { sleep } from './pool.js';
import { EVALUATE_TIMEOUT_MS } from './tab.js';

// One budget for navigate and the load event, which are one phase. A commit
// waits on response headers, so a silent server never returns Page.navigate.
export const PAGE_LOAD_TIMEOUT_MS = 35_000;

// A detail fetch is bounded in three phases rather than one, so the wait on a
// person is never part of the wait on a renderer. See CLAUDE.md.
export const LOAD_PHASE_TIMEOUT_MS =
  PAGE_LOAD_TIMEOUT_MS + // navigate and the load event
  2 * EVALUATE_TIMEOUT_MS + // waitForDomStable, both its evaluates
  10_000; // the warm-up scroll

// Spent only when a challenge is on the page, and mostly on the human — which
// is why it is not folded into the phases that wait on a renderer.
export const CHALLENGE_PHASE_TIMEOUT_MS =
  15_000 + // the auto solve's clear poll
  config.botBypass.settleTimeoutMs + // the post-solve settle
  config.botBypass.manualTimeoutMs; // a human solving it

export const EXTRACT_PHASE_TIMEOUT_MS =
  2 * EVALUATE_TIMEOUT_MS + // waitForDetailContent, one poll plus its deadline
  15_000; // the three extract evaluates

/**
 * Covers SPAs that fetch after load, where network idle fires before the panel
 * is populated. A MutationObserver settles it without site-specific selectors.
 */
export async function waitForDomStable(
  client: CDP.Client,
  url: string,
  quietMs = 300,
  timeoutMs = 6_000,
): Promise<void> {
  const { Runtime } = client;
  const start = Date.now();
  // Every mutation resets the debounce timer.
  await withTimeout(
    Runtime.evaluate({
      expression: `(function() {
      window.__domStable = false;
      if (window.__domStableObs) { try { window.__domStableObs.disconnect(); } catch(e){} }
      let t = setTimeout(function() { window.__domStable = true; }, ${quietMs});
      const obs = new MutationObserver(function() {
        clearTimeout(t);
        t = setTimeout(function() { window.__domStable = true; obs.disconnect(); }, ${quietMs});
      });
      window.__domStableObs = obs;
      obs.observe(document.body, { childList: true, subtree: true, attributes: false, characterData: false });
    })()`,
      returnByValue: false,
    }),
    EVALUATE_TIMEOUT_MS,
    'domStable observer',
  ).catch(() => {});

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // A renderer stuck in a loop answers no evaluate at all, and this loop
    // cannot re-check its deadline while one await hangs.
    const result = await withTimeout(
      Runtime.evaluate({ expression: 'window.__domStable === true', returnByValue: true }),
      EVALUATE_TIMEOUT_MS,
      'domStable poll',
    ).catch(() => null);
    if (result?.result?.value === true) break;
    await sleep(100);
  }
  log(`[browser]   domStable ${url} (${Date.now() - start}ms)`, 'debug');
}

const MAX_PENDING_NAMED = 3;

function pendingOf(pending: Map<string, string>): string {
  const urls = [...pending.values()].slice(0, MAX_PENDING_NAMED).map((u) => u.slice(0, 160));
  return urls.length > 0 ? `${pending.size} pending: ${urls.join(', ')}` : '0 pending';
}

/**
 * Resolves on `idleMs` idle, `stallMs` without progress, or `hardTimeoutMs`.
 * Tracked by id, so duplicate or out-of-order CDP events cannot drift a counter.
 *
 * Call BEFORE Page.navigate so no events are missed.
 */
export function waitForNetworkIdle(
  client: CDP.Client,
  idleMs = 1500,
  stallMs = 5_000,
  hardTimeoutMs = 30_000,
): Promise<{ timedOut: boolean }> {
  // By id, with its URL, so a stall can say what it waited on.
  const pending = new Map<string, string>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let resolved = false;

  return new Promise<{ timedOut: boolean }>((resolve) => {
    const done = (timedOut: boolean) => {
      if (resolved) return;
      resolved = true;
      cleanup();
      resolve({ timedOut });
    };

    const scheduleIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = pending.size === 0 ? setTimeout(() => done(false), idleMs) : null;
    };

    // Any change to the pending set is forward progress; keep waiting for it
    // up to hardTimeoutMs.
    const resetStallTimer = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        log(
          `[browser] waitForNetworkIdle: stalled ${stallMs}ms with no progress (${pendingOf(pending)})`,
          'warn',
        );
        done(true);
      }, stallMs);
    };

    // blob: (worker inline scripts) never emits loadingFinished, and
    // chrome-extension: says nothing about the page's own idle state.
    const onRequest = ({
      requestId,
      request,
    }: {
      requestId: string;
      request?: { url?: string };
    }) => {
      const url = request?.url ?? '';
      if (url.startsWith('blob:') || url.startsWith('chrome-extension:')) return;
      pending.set(requestId, url);
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      resetStallTimer();
    };

    const onFinished = ({ requestId }: { requestId: string }) => {
      if (!pending.delete(requestId)) return;
      resetStallTimer();
      scheduleIdle();
    };

    const hardTimeoutId = setTimeout(() => {
      log(
        `[browser] waitForNetworkIdle: hard timeout after ${hardTimeoutMs}ms (${pendingOf(pending)})`,
        'error',
      );
      done(true);
    }, hardTimeoutMs);

    const cleanup = () => {
      clearTimeout(hardTimeoutId);
      if (idleTimer) clearTimeout(idleTimer);
      if (stallTimer) clearTimeout(stallTimer);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const em = client as any;
      em.removeListener('Network.requestWillBeSent', onRequest);
      em.removeListener('Network.loadingFinished', onFinished);
      em.removeListener('Network.loadingFailed', onFinished);
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const em = client as any;
    em.on('Network.requestWillBeSent', onRequest);
    em.on('Network.loadingFinished', onFinished);
    em.on('Network.loadingFailed', onFinished);

    resetStallTimer();
    scheduleIdle(); // resolve immediately if already idle
  });
}

/**
 * A couple of small downward wheel ticks, a tiny correction, jittered timing:
 * the trusted pointer/wheel events every real user produces.
 */
export async function warmupScroll(
  client: CDP.Client,
  humanInput = config.humanInput,
): Promise<void> {
  if (!humanInput) return;
  try {
    const down = 180 + Math.floor(Math.random() * 260);
    await humanScroll(client, { deltaY: down, durationMs: 450 });
    await sleep(180 + Math.floor(Math.random() * 220));
    // Roughly 1-in-3 chance of a small upward correction, like rereading.
    if (Math.random() < 0.35) {
      await humanScroll(client, {
        deltaY: -(40 + Math.floor(Math.random() * 80)),
        durationMs: 260,
      });
    }
  } catch (err) {
    log(
      `[browser] warmupScroll failed: ${err instanceof Error ? err.message : String(err)}`,
      'debug',
    );
  }
}
