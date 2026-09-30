import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobFacts, SubmitResult } from '@jobbot/api/contract';
import type { JobMessage, JobReply } from '#src/scripts/shared.js';

// The real service worker, run against a fake Chrome and a fake jobbot API.

type Listener = (message: JobMessage, sender: unknown, reply: (reply: JobReply) => void) => boolean;

function posting(id: string): JobFacts {
  return {
    url: `https://www.linkedin.com/jobs/view/${id}/`,
    site: 'www.linkedin.com',
    title: `Posting ${id}`,
    text: 'Senior React engineer, remote',
  };
}

const P1 = posting('1');
const P2 = posting('2');
const P3 = posting('3');
// Pinned here, not imported, so a change to the worker's constant fails these tests.
const SETTLE_MS = 6_000;
const QUEUED: SubmitResult = { status: 'queued', id: 1, ghost: { verdict: 'clear', signals: [] } };

/** Session storage and the badge outlive a worker Chrome stops; its listeners do not. */
function fakeChrome() {
  const session: Record<string, unknown> = {};
  let badge = '';
  let onMessage: Listener | undefined;
  const chrome = {
    runtime: {
      onMessage: {
        addListener: (listener: Listener) => {
          onMessage = listener;
        },
      },
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      session: {
        get: async (key: string) => ({ [key]: structuredClone(session[key]) }),
        set: async (items: Record<string, unknown>) => {
          Object.assign(session, structuredClone(items));
        },
      },
    },
    action: {
      setBadgeText: async ({ text }: { text: string }) => {
        badge = text;
      },
    },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
  };
  return {
    chrome,
    session,
    badge: () => badge,
    /** What the content script does with the posting open on the page. */
    send: (facts: JobFacts) =>
      new Promise<JobReply>((reply) => onMessage!({ type: 'job', facts }, {}, reply)),
  };
}

/** Each POST /api/jobs waits for the test to answer it, oldest first. */
function fakeApi() {
  const requests: string[] = [];
  const held: { resolve: (res: Response) => void; reject: (err: Error) => void }[] = [];
  const next = () => {
    const request = held.shift();
    if (!request) throw new Error('no send is waiting for an answer');
    return request;
  };
  return {
    requests,
    fetch: (input: string, init?: RequestInit): Promise<Response> => {
      const method = init?.method ?? 'GET';
      const { pathname } = new URL(input);
      requests.push(`${method} ${pathname}`);
      if (method === 'POST' && pathname === '/api/jobs') {
        return new Promise((resolve, reject) => held.push({ resolve, reject }));
      }
      return Promise.resolve(Response.json({}));
    },
    answer: () => next().resolve(Response.json(QUEUED, { status: 202 })),
    refuse: () => next().resolve(new Response('title: expected string', { status: 400 })),
    fail: () => next().reject(new TypeError('fetch failed')),
  };
}

let browser: ReturnType<typeof fakeChrome>;
let api: ReturnType<typeof fakeApi>;

/** Lets the worker's storage and fetch calls finish, the clock standing still. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Chrome starts the worker, or starts it again after stopping it idle, its timers gone with it. */
async function startWorker(): Promise<void> {
  vi.clearAllTimers();
  vi.resetModules();
  await import('#src/scripts/service-worker.js');
  await settle();
}

async function sendAnswered(facts: JobFacts): Promise<JobReply> {
  const reply = browser.send(facts);
  await settle();
  api.answer();
  await settle();
  return reply;
}

async function sendFailed(facts: JobFacts, failure: 'fail' | 'refuse'): Promise<JobReply> {
  const reply = browser.send(facts);
  await settle();
  api[failure]();
  await settle();
  return reply;
}

beforeEach(async () => {
  vi.useFakeTimers();
  browser = fakeChrome();
  api = fakeApi();
  vi.stubGlobal('chrome', browser.chrome);
  vi.stubGlobal('fetch', api.fetch);
  await startWorker();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the toolbar badge', () => {
  it('counts a posting the moment a page hands it over, before the API answers', async () => {
    const reply = browser.send(P1);
    await settle();
    expect(browser.badge()).toBe('1');

    api.answer();
    await settle();
    expect(await reply).toMatchObject({ ok: true, status: 'queued' });
    expect(browser.badge()).toBe('1');
  });

  it('drops sent postings once the quiet period passes, a posting inside it holding the count', async () => {
    await sendAnswered(P1);
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1_000);
    expect(browser.badge()).toBe('1');

    await sendAnswered(P2);
    expect(browser.badge()).toBe('2');
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(browser.badge()).toBe('2');
    await vi.advanceTimersByTimeAsync(1);
    expect(browser.badge()).toBe('');
  });

  it('keeps a posting the API never got until the page sends it again and it is answered', async () => {
    expect(await sendFailed(P1, 'fail')).toEqual({ ok: false });
    expect(browser.badge()).toBe('!');

    await sendAnswered(P2);
    expect(browser.badge()).toBe('2');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('1');

    // The page resends a failed posting on its next change: still one posting.
    const resent = browser.send(P1);
    await settle();
    expect(browser.badge()).toBe('1');
    api.answer();
    await settle();
    await resent;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('');
  });

  it('lets a posting the API refused leave the count, "!" holding until a send succeeds', async () => {
    expect(await sendFailed(P1, 'refuse')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('!');

    await sendAnswered(P2);
    expect(browser.badge()).toBe('1');
  });

  it('keeps unsent postings and the tally across a restart of the service worker', async () => {
    await sendAnswered(P1);
    await sendFailed(P2, 'fail');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    await startWorker();
    expect(browser.badge()).toBe('!');
    await sendAnswered(P3);
    expect(browser.badge()).toBe('2');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('1');
    expect(browser.session.stats).toMatchObject({ sent: 2, queued: 2 });
  });

  it('asks the API only to take the posting, never how far classifying got', async () => {
    await sendAnswered(P1);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(api.requests).toEqual(['GET /api/settings', 'POST /api/jobs']);
  });
});
