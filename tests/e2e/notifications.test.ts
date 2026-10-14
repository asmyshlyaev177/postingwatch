/**
 * When the digest actually goes out, against a real API process: its worker, its
 * SQLite, its notifier, and a stand-in for Telegram on localhost.
 *
 * No browser and no LLM — the postings are submitted over HTTP and every gate is
 * off. `pnpm test:e2e`.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { JobsPage } from '@postingwatch/api/contract';
import { startApi, startFakeTelegram, telegramEnv } from './harness.js';
import type { Api, FakeTelegram } from './harness.js';

/** Short enough that a whole case runs in seconds, long enough to tell the
 *  phases apart on a loaded machine. */
const DEBOUNCE_MS = 500;
/** Three windows with nothing sent is the evidence that the hold is real. */
const QUIET_PROOF_MS = DEBOUNCE_MS * 3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (ok(last)) return last;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error(`timed out; last value: ${JSON.stringify(last)}`);
}

let telegram: FakeTelegram;
let api: Api;

const sent = () => telegram.calls.filter((c) => c.method === 'sendMessage');

const post = (p: string, body: unknown) =>
  fetch(`${api.url}${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const submitPosting = (n: number) =>
  post('/api/jobs', {
    url: `https://example.com/jobs/${n}`,
    site: 'example',
    title: `React developer ${n}`,
    text: 'Remote React developer, TypeScript.',
  });

const settled = (page: JobsPage) =>
  page.items.length > 0 &&
  page.items.every((j) => j.status !== 'pending' && j.status !== 'processing');

const jobsSettled = () =>
  waitFor(
    async () => api.json<JobsPage>('/api/jobs?limit=200&days=0'),
    settled,
  );

/** No browser: the postings are submitted over HTTP, and the only Telegram is the stand-in. */
const apiEnv = (): Record<string, string> => ({
  MAX_AGE_DAYS: '0',
  ...telegramEnv(telegram),
  NOTIFY_DEBOUNCE_MS: String(DEBOUNCE_MS),
});

beforeEach(async () => {
  telegram = await startFakeTelegram();
});

afterEach(async () => {
  await api?.stop();
  await telegram.close();
});

describe('when the digest goes out', () => {
  it('holds everything until the fetch run reports it has finished', async () => {
    api = await startApi(null, apiEnv());
    await post('/api/fetch/state', { active: true, walls: [] });

    await submitPosting(1);
    await jobsSettled();
    // The queue is empty and the window has passed several times over. Before
    // the run was declared, this is the point the digest escaped mid-session.
    await sleep(QUIET_PROOF_MS);
    expect(sent()).toEqual([]);

    await submitPosting(2);
    await jobsSettled();
    await sleep(QUIET_PROOF_MS);
    expect(sent()).toEqual([]);

    const endedAt = Date.now();
    await post('/api/fetch/state', {
      active: false,
      walls: [{ site: 'blocked-site', url: 'https://blocked.test', botBlocked: true }],
    });

    await waitFor(
      async () => sent(),
      (calls) => calls.length > 0,
    );
    await sleep(QUIET_PROOF_MS);

    const messages = sent();
    expect(messages).toHaveLength(1);
    expect(messages[0].at).toBeGreaterThanOrEqual(endedAt);
    // Both postings and the blocked site, in the one message.
    expect(messages[0].text).toContain('React developer 1');
    expect(messages[0].text).toContain('React developer 2');
    expect(messages[0].text).toContain('blocked-site');
  });

  it('gives up on a run that died without reporting, so nothing is stuck', async () => {
    api = await startApi(null, { ...apiEnv(), FETCH_ACTIVE_TTL_MS: String(DEBOUNCE_MS) });
    await post('/api/fetch/state', { active: true, walls: [] });

    await submitPosting(1);
    await jobsSettled();

    await waitFor(
      async () => sent(),
      (calls) => calls.length > 0,
      15_000,
    );
    expect(sent()[0].text).toContain('React developer 1');
  });
});
