// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DASHBOARD_SOURCE, EXTENSION_SOURCE } from '@postingwatch/core/extension-bridge';
import type { BridgeMessage, CheckOutcome } from '@postingwatch/core/extension-bridge';

// The real bridge script on the dashboard page, over a fake Chrome whose worker the test answers.

// Pinned here, not imported: longer than the worker's 10 s GET plus its 25 s wait, so its answer comes first.
const ANSWER_WAIT_MS = 45_000;

type Asked = { type: string; jobId?: number };

function fakeChrome() {
  const asked: Asked[] = [];
  let accept: (isAccepted: boolean) => void = () => {};
  const checks: { resolve: (outcome: CheckOutcome) => void; reject: (err: Error) => void }[] = [];
  const chrome = {
    runtime: {
      sendMessage: (message: Asked) => {
        asked.push(message);
        if (message.type === 'dashboard-hello') return new Promise((resolve) => (accept = resolve));
        return new Promise((resolve, reject) => checks.push({ resolve, reject }));
      },
    },
  };
  return {
    chrome,
    /** Every message the bridge sent the worker, in order. */
    asked,
    /** The worker answering whether this page is the dashboard. */
    accept: (isAccepted: boolean) => accept(isAccepted),
    /** The worker answering the oldest check still open. */
    answer: (outcome: CheckOutcome) => checks.shift()!.resolve(outcome),
    /** The worker's message channel closing under the oldest check. */
    fail: () => checks.shift()!.reject(new Error('Could not establish connection')),
  };
}

let browser: ReturnType<typeof fakeChrome>;
// What the bridge posted to the page; happy-dom would deliver it on a real timer, into a later test.
let posted: BridgeMessage[] = [];
let targetOrigins: string[] = [];
// Each test loads the script again, so the listeners of the one before must go.
let listeners: Parameters<typeof window.addEventListener>[] = [];

/** Lets the bridge's messages to the worker finish. */
const flush = () => vi.advanceTimersByTimeAsync(10);

/** The dashboard page posting to its own window, as the bridge script sees it. */
function pagePost(
  data: unknown,
  { origin = location.origin, source = window as Window | null } = {},
) {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
}

async function loadBridge(isAccepted = true): Promise<void> {
  vi.resetModules();
  await import('#src/scripts/dashboard-bridge.js');
  browser.accept(isAccepted);
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  posted = [];
  browser = fakeChrome();
  vi.stubGlobal('chrome', browser.chrome);
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((...args) => {
    listeners.push(args);
    add(...args);
  });
  targetOrigins = [];
  vi.spyOn(window, 'postMessage').mockImplementation((message: unknown, targetOrigin?: unknown) => {
    posted.push(message as BridgeMessage);
    targetOrigins.push(String(targetOrigin));
  });
});

afterEach(() => {
  for (const [type, listener] of listeners) window.removeEventListener(type, listener);
  listeners = [];
  // Never `*`: the page's own origin is the only one that may read an answer.
  expect(new Set(targetOrigins)).toEqual(new Set(posted.length > 0 ? [location.origin] : []));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const READY: BridgeMessage = { source: EXTENSION_SOURCE, type: 'ready' };
const checkJob = (jobId: unknown = 42, requestId: unknown = 'r1') => ({
  source: DASHBOARD_SOURCE,
  type: 'check-job',
  requestId,
  jobId,
});

describe('the dashboard bridge', () => {
  it('says ready only once the worker accepts the page', async () => {
    vi.resetModules();
    await import('#src/scripts/dashboard-bridge.js');
    await flush();
    expect(browser.asked).toEqual([{ type: 'dashboard-hello' }]);
    expect(posted).toEqual([]);

    browser.accept(true);
    await flush();
    expect(posted).toEqual([READY]);
  });

  // The worker refuses a page whose origin the API URL does not name, so the dashboard can say so.
  it('tells a page the worker refuses so once, and relays nothing', async () => {
    await loadBridge(false);
    pagePost({ source: DASHBOARD_SOURCE, type: 'ping' });
    pagePost(checkJob());
    await flush();
    expect(posted).toEqual([{ source: EXTENSION_SOURCE, type: 'refused' }]);
    expect(browser.asked).toEqual([{ type: 'dashboard-hello' }]);
  });

  it('posts nothing when the worker cannot be reached', async () => {
    browser.chrome.runtime.sendMessage = () =>
      Promise.reject(new Error('Extension context invalidated.'));
    vi.resetModules();
    await import('#src/scripts/dashboard-bridge.js');
    await flush();
    expect(posted).toEqual([]);
  });

  it('answers each ping with ready', async () => {
    await loadBridge();
    pagePost({ source: DASHBOARD_SOURCE, type: 'ping' });
    pagePost({ source: DASHBOARD_SOURCE, type: 'ping' });
    await flush();
    expect(posted).toEqual([READY, READY, READY]);
  });

  it('relays a check to the worker and posts its outcome under the same request id', async () => {
    await loadBridge();
    pagePost(checkJob(42, 'r1'));
    pagePost(checkJob(43, 'r2'));
    await flush();
    expect(browser.asked.slice(1)).toEqual([
      { type: 'check-job', jobId: 42 },
      { type: 'check-job', jobId: 43 },
    ]);

    browser.answer({ outcome: 'closed' });
    browser.answer({ outcome: 'unread' });
    await flush();
    expect(posted.slice(1)).toEqual([
      {
        source: EXTENSION_SOURCE,
        type: 'check-result',
        requestId: 'r1',
        result: { outcome: 'closed' },
      },
      {
        source: EXTENSION_SOURCE,
        type: 'check-result',
        requestId: 'r2',
        result: { outcome: 'unread' },
      },
    ]);
  });

  it('posts a failure when the worker throws or never answers', async () => {
    await loadBridge();
    pagePost(checkJob(42, 'thrown'));
    pagePost(checkJob(43, 'silent'));
    await flush();
    browser.fail();
    await flush();
    expect(posted.slice(1)).toMatchObject([
      { type: 'check-result', requestId: 'thrown', result: { outcome: 'failed' } },
    ]);

    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS);
    expect(posted.slice(1)).toMatchObject([
      { requestId: 'thrown', result: { outcome: 'failed' } },
      { requestId: 'silent', result: { outcome: 'failed' } },
    ]);
  });

  it('ignores another source, another origin, another window and malformed checks', async () => {
    await loadBridge();
    pagePost({ ...checkJob(), source: 'someone-else' });
    pagePost(checkJob(), { origin: 'http://evil.localhost:1356' });
    pagePost(checkJob(), { source: null });
    for (const jobId of [0, -1, 1.5, '42', null]) pagePost(checkJob(jobId));
    for (const requestId of ['', 7, null]) pagePost(checkJob(42, requestId));
    pagePost({ source: DASHBOARD_SOURCE, type: 'check-job', jobId: 42 });
    pagePost({ source: DASHBOARD_SOURCE, type: 'open-tab', url: 'https://example.com' });
    pagePost(null);
    pagePost('check-job');
    await flush();
    expect(browser.asked).toEqual([{ type: 'dashboard-hello' }]);
    expect(posted).toEqual([READY]);
  });
});
