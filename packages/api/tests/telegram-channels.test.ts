import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import type { Server } from 'node:http';

// Set before core's config is imported, so the settings and the results land in throwaway places.
vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-telegram-${process.pid}`;
  process.env.SETTINGS_FILE = `${dir}.jsonc`;
  process.env.DATA_DIR = dir;
});

vi.mock('@postingwatch/core/debug', () => ({ log: vi.fn() }));

const discovery = vi.hoisted(() => ({
  finish: (_: unknown[]) => {},
  fail: (_: Error) => {},
}));
vi.mock('@postingwatch/fetcher/telegram-discovery', () => ({
  discoverChannels: vi.fn(
    ({ onProgress }: { onProgress: (p: object) => void }) =>
      new Promise((resolve, reject) => {
        onProgress({ step: 'read', done: 3, total: 9 });
        discovery.finish = resolve;
        discovery.fail = reject;
      }),
  ),
}));

import { config } from '@postingwatch/core/config';
import { writeSettings } from '@postingwatch/core/settings';
import { discoverChannels } from '@postingwatch/fetcher/telegram-discovery';
import { createApp } from '#src/server.js';
import type { ChannelReport, TelegramChannels } from '#src/contract.js';

let server: Server;
let base: string;

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as TelegramChannels };
};
const channels = async () => (await call('GET', '/api/telegram/channels')).json;
const until = async (isDone: (view: TelegramChannels) => boolean) => {
  for (let view = await channels(); ; view = await channels()) if (isDone(view)) return view;
};

const report = (channel: string, matchingPerWeek: number): ChannelReport => ({
  channel,
  title: channel,
  subscribers: 1200,
  lastPostDays: 1,
  postsPerWeek: 5,
  matchingPerWeek,
  language: 'english',
});

// Commented out, and still scored: its numbers show beside the channels a run finds.
const SITES = 'https://weworkremotely.com/remote-jobs\n// https://t.me/s/amber_badger_it';

beforeAll(async () => {
  writeSettings({
    jobSites: SITES,
    googleSearchKeywords: ['Frontend'],
    keywords: ['react', 'typescript'],
  });
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.createServer().listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(config.dataDir, { recursive: true, force: true });
  fs.rmSync(process.env.SETTINGS_FILE ?? '', { force: true });
});

describe('Telegram channels', () => {
  it('answers no channels before any discovery', async () => {
    expect(await channels()).toEqual({
      discovery: { state: 'idle' },
      discoveredAt: null,
      channels: [],
    });
  });

  it('runs one discovery at a time on the search, and lists what it scored best first', async () => {
    const started = await call('POST', '/api/telegram/discover', {});
    expect(started.status).toBe(202);
    expect(started.json.discovery).toMatchObject({ state: 'running' });
    const running = await until(
      (v) => v.discovery.state === 'running' && v.discovery.progress !== null,
    );
    expect(running.discovery).toMatchObject({ progress: { step: 'read', done: 3, total: 9 } });
    expect((await call('POST', '/api/telegram/discover', {})).status).toBe(409);
    expect(discoverChannels).toHaveBeenCalledWith(
      expect.objectContaining({
        titles: ['Frontend'],
        watched: ['amber_badger_it'],
        rules: expect.objectContaining({ keywords: ['react', 'typescript'] }),
      }),
    );

    discovery.finish([report('cobalt_heron_jobs', 2), report('amber_badger_it', 0.5)]);
    const done = await until((v) => v.discovery.state === 'idle');
    expect(done.discoveredAt).toEqual(expect.any(Number));
    expect(done.channels.map((c) => [c.channel, c.matchingPerWeek])).toEqual([
      ['cobalt_heron_jobs', 2],
      ['amber_badger_it', 0.5],
    ]);
  });

  it('says why a run failed, and keeps the channels the last one found', async () => {
    await call('POST', '/api/telegram/discover', {});
    discovery.fail(new Error('lyzem.com went away'));
    const failed = await until((v) => v.discovery.state === 'failed');
    expect(failed.discovery).toEqual({ state: 'failed', error: 'lyzem.com went away' });
    expect(failed.channels).toHaveLength(2);
  });
});
