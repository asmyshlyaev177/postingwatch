/**
 * When the digest actually goes out, against a real API process: its worker, its
 * SQLite, its notifier, and a stand-in for Telegram on localhost.
 *
 * No browser and no LLM — the postings are submitted over HTTP and every gate is
 * off. `pnpm test:e2e`.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JobsPage } from '@jobbot/api/contract';
import { ROOT, freePort, quietEnv, startFakeTelegram, telegramEnv } from './harness.js';
import type { FakeTelegram } from './harness.js';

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
let api: ChildProcess;
let apiUrl: string;
let dataDir: string;

const sent = () => telegram.calls.filter((c) => c.method === 'sendMessage');

const post = (p: string, body: unknown) =>
  fetch(`${apiUrl}${p}`, {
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
    async () => (await fetch(`${apiUrl}/api/jobs?limit=200&days=0`)).json() as Promise<JobsPage>,
    settled,
  );

async function startApi(env: Record<string, string>): Promise<void> {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-notify-'));
  const port = await freePort();
  apiUrl = `http://127.0.0.1:${port}`;
  api = spawn('pnpm', ['exec', 'tsx', 'packages/api/src/index.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      // Every LLM gate off and no live config file read, so a plain posting
      // passes on structure alone and the only Telegram is the stand-in.
      ...quietEnv(dataDir),
      MAX_AGE_DAYS: '0',
      ...telegramEnv(telegram),
      NOTIFY_DEBOUNCE_MS: String(DEBOUNCE_MS),
      PORT: String(port),
      DASHBOARD_PORT: String(port),
      API_HOST: '127.0.0.1',
      ...env,
    },
    stdio: 'ignore',
  });
  await waitFor(
    () => fetch(`${apiUrl}/api/health`),
    (r) => r.ok,
    30_000,
  );
}

beforeEach(async () => {
  telegram = await startFakeTelegram();
});

afterEach(async () => {
  api?.kill();
  await telegram.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('when the digest goes out', () => {
  it('holds everything until the fetch run reports it has finished', async () => {
    await startApi({});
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
    await startApi({ FETCH_ACTIVE_TTL_MS: String(DEBOUNCE_MS) });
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
