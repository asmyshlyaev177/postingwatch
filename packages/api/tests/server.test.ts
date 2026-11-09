import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import type { Server } from 'node:http';

// Set before core's config is imported, so a settings write lands in a
// throwaway file rather than the real one.
vi.hoisted(() => {
  process.env.SETTINGS_FILE = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-api-${process.pid}.jsonc`;
});

vi.mock('@postingwatch/core/debug', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: (_s: string, fn: () => unknown) => fn(),
  newRunId: () => 'run',
}));
vi.mock('@postingwatch/core/notifier', () => ({
  sendNotification: vi.fn(),
  sendEntryTelegram: vi.fn(),
  notifyDesktop: vi.fn(),
  isTelegramEnabled: () => false,
  isEmailEnabled: () => false,
}));
vi.mock('@postingwatch/core/llm', () => ({
  llmInUse: vi.fn(() => false),
  getLlmConn: vi.fn(),
  testModelConnection: vi.fn(async (model: string) =>
    model === 'bad/model'
      ? { ok: false, ms: 4, error: '400: bad/model is not a valid model ID' }
      : { ok: true, ms: 4 },
  ),
}));
vi.mock('@postingwatch/core/search-brief', () => ({
  draftSearchSettings: vi.fn(async (brief: string) => {
    if (brief.includes('refuse')) throw new Error('OpenRouter 401: No auth credentials found');
    return {
      googleSearchKeywords: ['Product Manager'],
      googleSearchMatch: 'any',
      keywords: ['roadmap', 'backlog'],
      stopWords: ['intern'],
      areas: 'product: owns the roadmap',
      relevantAreas: ['product'],
      workTypes: ['remote'],
      allowedLocations: [],
      excludedLocations: [],
      allowedLanguages: ['English'],
      minMonthlySalaryUsd: 0,
      siteScope: 'any',
    };
  }),
}));
// What xrandr would list on a machine with one panel; the route only hands it on.
vi.mock('@postingwatch/core/monitors', () => ({
  listMonitors: () => ({
    monitors: [{ index: 0, name: 'eDP-1', width: 1920, height: 1080, x: 0, y: 0 }],
    note: null,
  }),
}));
vi.mock('@postingwatch/core/health/site-health', () => ({
  degradedSites: () => [],
  loadHealth: () => ({ 'quiet.test': { zeroRuns: 5, lastLinks: 40 } }),
}));
// The fetcher's streaks as one run left them: Lever's company gone from 9 pages over 2 runs.
vi.mock('@postingwatch/core/health/handler-health', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@postingwatch/core/health/handler-health')>()),
  loadHandlerHealth: () => ({
    lever: {
      company: {
        required: true,
        pages: 40,
        found: 40,
        missed: 9,
        missedRuns: 2,
        missedSince: '2026-10-03T08:00:00.000Z',
      },
      location: { pages: 40, found: 30, missed: 2, missedRuns: 1 },
    },
    ashby: { posted: { required: true, pages: 10, found: 10, missed: 0, missedRuns: 0 } },
  }),
}));
// A source's own skip reason is the one gate this stub honours, so a test can
// ask for a dropped row.
vi.mock('@postingwatch/core/classify', () => ({
  classifyJob: vi.fn(async (_job: unknown, facts: { title?: string; skipReason?: string }) =>
    facts.skipReason
      ? { status: 'dropped', reason: `filter=${facts.skipReason}` }
      : { status: 'passed', title: facts.title },
  ),
  // The worker tells a missing answer from a verdict by it, whatever the stub answers.
  NoModelAnswerError: class NoModelAnswerError extends Error {},
  NO_MODEL_ANSWER: 'no answer from the model',
}));

// An armed schedule must never start a real fetcher here: a run drives a browser, spends LLM
// credit and messages Telegram. fetch-run.test.ts covers the run itself.
vi.mock('#src/fetch-run.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#src/fetch-run.js')>()),
  startFetchRun: vi.fn(() => ({ ok: false, error: 'no runs in this test' })),
}));

// A settings save that turns the container on must never run docker here; container-build.test.ts
// covers the check and the build.
const containerStatus = vi.hoisted(() => ({
  mode: 'nvidia' as const,
  state: 'checking' as const,
  checks: [],
  agentPrompt: null,
  log: [],
  startedAt: null,
  endedAt: null,
  error: null,
}));
vi.mock('#src/container-build.js', () => ({
  startBrowserContainerRefresh: vi.fn(),
  getBrowserContainerStatus: vi.fn(() => containerStatus),
  readBrowserContainerStatus: vi.fn(() => containerStatus),
  startBrowserContainer: vi.fn(async () => {}),
}));

import { config, settingsFile } from '@postingwatch/core/config';
import { closeDb, getDb, openDb } from '@postingwatch/core/db';
import { LIST_PAGE_RECHECK_DAYS } from '@postingwatch/core/urls';
import { SITE_PROBLEMS } from '@postingwatch/core/health/site-problems';
import { sendEntryTelegram } from '@postingwatch/core/notifier';
import { llmInUse, testModelConnection } from '@postingwatch/core/llm';
import { draftSearchSettings } from '@postingwatch/core/search-brief';
import {
  clearModelOutage,
  noteModelError,
  noteUnansweredJob,
} from '@postingwatch/core/model-health';
import { startWorker } from '@postingwatch/core/queue';
import type { Worker } from '@postingwatch/core/queue';
import { ENV_KEYS, SECRET_DESTINATIONS, SECRET_KEYS } from '@postingwatch/core/settings';
import type { SettingKey, SettingsView } from '@postingwatch/core/settings';
import {
  getBrowserContainerStatus,
  readBrowserContainerStatus,
  startBrowserContainer,
  startBrowserContainerRefresh,
} from '#src/container-build.js';
import { stopFetchSchedule } from '#src/fetch-schedule.js';
import { createApp } from '#src/server.js';
import type { App } from '#src/server.js';
import type {
  BrowserContainerStatus,
  FetchSchedule,
  Health,
  Job,
  JobCounts,
  JobDetail,
  JobsPage,
  SiteReport,
} from '#src/contract.js';
import { connect, openedOf, sendRawHandshake } from './socket-client.js';

let app: App;
let server: Server;
let base: string;
let worker: Worker;
const onQueued = vi.fn();
const onSubmitted = vi.fn();
const onRechecked = vi.fn();

const call = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
};

const page = async (path: string): Promise<JobsPage> => (await call('GET', path)).json as JobsPage;

/** 'React body' is too thin a page for a ghost verdict either way. */
const UNREAD = { verdict: 'unknown', signals: [] };

const facts = (url: string, title = 'Senior React Developer', skipReason?: string) => ({
  url,
  site: 'example',
  text: 'React body',
  title,
  ...(skipReason ? { skipReason } : {}),
});

beforeAll(async () => {
  openDb(':memory:');
  worker = startWorker({ concurrency: 1, idlePollMs: 20 });
  app = createApp({ onQueued, onSubmitted, onRechecked });
  await new Promise<void>((resolve) => {
    server = app.createServer().listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as { port: number };
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  stopFetchSchedule();
  await worker.stop();
  await new Promise((resolve) => server.close(resolve));
  closeDb();
});

beforeEach(() => {
  onQueued.mockClear();
  onSubmitted.mockClear();
});

const until = async <T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> => {
  for (let i = 0; i < 100; i++) {
    const v = await read();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('condition never met');
};

const settled = (p: JobsPage): boolean =>
  p.items.every((j) => j.status !== 'pending' && j.status !== 'processing');

describe('a fetch, end to end', () => {
  const J1 = 'https://example.com/jobs/1';
  const J2 = 'https://example.com/jobs/2';

  it('checks links, takes facts, classifies in the background, lists the result', async () => {
    expect((await call('POST', '/api/links', { urls: [J1, J2] })).json).toEqual({
      unseen: [J1, J2],
    });
    // A second site listing the same job in the same fetch gets nothing back for it.
    expect((await call('POST', '/api/links', { urls: [J1] })).json).toEqual({ unseen: [] });

    const submit = await call('POST', '/api/jobs', facts(J1));
    expect(submit.status).toBe(202);
    expect(submit.json).toEqual({ status: 'queued', id: expect.any(Number), ghost: UNREAD });
    expect(onQueued).toHaveBeenCalledWith(submit.json.id);

    const listed = await until(() => page('/api/jobs'), settled);
    expect(listed).toEqual({
      items: [
        expect.objectContaining({
          id: submit.json.id,
          status: 'passed',
          site: 'example',
          url: J1,
          urls: [J1],
          title: 'Senior React Developer',
        }),
      ],
      next: null,
    });

    // Submitting it again names the job it already is, and its row may read differently now.
    onQueued.mockClear();
    onSubmitted.mockClear();
    onRechecked.mockClear();
    const again = await call('POST', '/api/jobs', facts(J1));
    expect(again.status).toBe(202);
    expect(again.json).toEqual({
      status: 'known',
      id: submit.json.id,
      ghost: UNREAD,
      jobStatus: 'passed',
    });
    expect(onRechecked).toHaveBeenCalledWith(submit.json.id);
    // Nothing to queue, but the source is still working: the digest's quiet
    // window waits on this, or it fires mid-session.
    expect(onQueued).not.toHaveBeenCalled();
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect((await call('POST', '/api/links', { urls: [J1] })).json).toEqual({ unseen: [] });
    expect((await call('GET', '/api/urls')).json).toEqual([J1]);
  });

  // A link over one run's cap stayed claimed for six hours, so every run in
  // between skipped it; the next fetch is meant to take it.
  it('hands a link it claimed but never took to the next fetch', async () => {
    const overCap = 'https://example.com/jobs/4';
    expect((await call('POST', '/api/links', { urls: [overCap] })).json).toEqual({
      unseen: [overCap],
    });
    expect((await call('POST', '/api/links', { urls: [overCap] })).json).toEqual({ unseen: [] });

    await call('POST', '/api/fetch/state', { active: false, walls: [] });

    expect((await call('POST', '/api/links', { urls: [overCap] })).json).toEqual({
      unseen: [overCap],
    });
  });
});

describe('the job list', () => {
  const L = (n: number) => `https://list.test/jobs/${n}`;

  it('filters by status, searches, and pages by id', async () => {
    const ids: number[] = [];
    for (const [url, title, skip] of [
      [L(1), 'Alpha role', undefined],
      [L(2), 'Beta role', 'too many applicants'],
      [L(3), 'Gamma role', undefined],
    ] as const) {
      ids.push((await call('POST', '/api/jobs', facts(url, title, skip))).json.id as number);
    }
    await until(
      () => page('/api/jobs?status=pending&status=processing'),
      (p) => p.items.length === 0,
    );

    const idsOf = (p: JobsPage) => p.items.map((j) => j.id);
    expect(idsOf(await page('/api/jobs?status=dropped'))).toEqual([ids[1]]);
    expect((await page('/api/jobs?status=dropped')).items[0].reason).toBe(
      'filter=too many applicants',
    );
    expect(idsOf(await page('/api/jobs?q=gamma'))).toEqual([ids[2]]);
    expect(idsOf(await page('/api/jobs?q=list.test&status=passed'))).toEqual([ids[2], ids[0]]);

    const first = await page('/api/jobs?limit=2');
    expect(first.items).toHaveLength(2);
    expect(first.next).toBe(first.items[1].id);
    const rest = await page(`/api/jobs?limit=2&before=${first.next}`);
    expect(idsOf(rest).every((id) => id < first.next!)).toBe(true);
    // A full page cannot know it is the last one; the page after it says so.
    expect(rest.next).toBe(rest.items[1].id);
    expect(await page(`/api/jobs?limit=2&before=${rest.next}`)).toEqual({ items: [], next: null });
  });

  it('shows the last MAX_AGE_DAYS by default, further back on request, and counts each status', async () => {
    config.maxAgeDays = 7;
    const D = (n: number) => `https://days.test/jobs/${n}`;
    const older = (await call('POST', '/api/jobs', facts(D(1), 'Delta older'))).json.id as number;
    const newer = (await call('POST', '/api/jobs', facts(D(2), 'Delta newer'))).json.id as number;
    await until(
      () => page('/api/jobs?q=delta'),
      (p) => p.items.length === 2 && settled(p),
    );
    getDb()
      .prepare('UPDATE jobs SET created_at = ? WHERE id = ?')
      .run(Date.now() - 30 * 86_400_000, older);

    const idsOf = (p: JobsPage) => p.items.map((j) => j.id);
    expect(idsOf(await page('/api/jobs?q=delta'))).toEqual([newer]);
    expect(idsOf(await page('/api/jobs?q=delta&days=60'))).toEqual([newer, older]);
    expect(idsOf(await page('/api/jobs?q=delta&days=0'))).toEqual([newer, older]);

    const counts = async (path: string) => (await call('GET', path)).json as JobCounts;
    const none = { pending: 0, processing: 0, passed: 0, dropped: 0, geo: 0, failed: 0, ghost: 0 };
    expect(await counts('/api/jobs/counts?q=delta')).toEqual({ ...none, passed: 1 });
    expect(await counts('/api/jobs/counts?q=delta&days=0')).toEqual({ ...none, passed: 2 });
    expect((await call('GET', '/api/jobs?days=-1')).status).toBe(400);
    expect((await call('GET', '/api/jobs/counts?days=x')).status).toBe(400);
  });
});

describe('one job', () => {
  it('answers the row the list shows, plus the facts it was submitted with', async () => {
    const submitted = {
      ...facts('https://detail.test/jobs/1', 'Detail role'),
      description: 'We build things.\n\nApply now.',
      location: 'Remote, EU',
      workTypes: ['on-site' as const, 'remote' as const],
      applyQuestions: [
        { label: 'Are you legally authorized to work in the U.S.?', isRequired: true },
        { label: 'Which office?', isRequired: false, options: ['Tbilisi', 'Remote'] },
      ],
    };
    const id = (await call('POST', '/api/jobs', submitted)).json.id as number;
    const [listed] = (await until(() => page('/api/jobs?q=Detail role'), settled)).items;

    const res = await call('GET', `/api/jobs/${id}`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ...listed, facts: submitted, blocks: expect.anything() });
  });

  it('says what each block list would add for the job and which entries block it', async () => {
    const submitted = {
      ...facts('https://www.blocks.test/jobs/1', 'Blocks role'),
      company: 'Acme, Inc.',
    };
    const id = (await call('POST', '/api/jobs', submitted)).json.id as number;
    await call('PATCH', '/api/settings', { blacklistedUrls: ['blocks.test', 'blocks.test/jobs'] });

    const { json } = await call('GET', `/api/jobs/${id}`);
    await call('PATCH', '/api/settings', { blacklistedUrls: [] });
    expect((json as JobDetail).blocks).toEqual({
      company: { entry: 'Acme, Inc.', blockedBy: [] },
      website: { entry: 'blocks.test', blockedBy: ['blocks.test', 'blocks.test/jobs'] },
      places: [],
    });
  });

  it('refuses an apply form that is not a list of labelled questions', async () => {
    const malformed = {
      ...facts('https://detail.test/jobs/2', 'Bad form'),
      applyQuestions: [{ isRequired: true }],
    };
    expect((await call('POST', '/api/jobs', malformed)).status).toBe(400);
  });

  it('answers 404 for a job not on record and 400 for a malformed id', async () => {
    expect((await call('GET', '/api/jobs/999999')).status).toBe(404);
    expect((await call('GET', '/api/jobs/x')).status).toBe(400);
    expect((await call('GET', '/api/jobs/0')).status).toBe(400);
    // A sibling route, not an id.
    expect((await call('GET', '/api/jobs/counts')).status).toBe(200);
  });
});

describe('likely ghosts', () => {
  const G = (n: number) => `https://ghost.test/jobs/${n}`;
  const idsOf = (p: JobsPage) => p.items.map((j) => j.id);
  const stale = (url: string) => ({ ...facts(url, 'Ghost role'), posted: '3 months ago' });
  const ghost = { verdict: 'ghost', signals: [{ id: 'stale', detail: expect.any(String) }] };
  let ghostId: number;
  let plainId: number;

  beforeAll(async () => {
    ghostId = (await call('POST', '/api/jobs', stale(G(1)))).json.id as number;
    plainId = (await call('POST', '/api/jobs', facts(G(2), 'Plain role'))).json.id as number;
    await until(
      () => page('/api/jobs?q=ghost.test'),
      (p) => p.items.length === 2 && settled(p),
    );
  });

  // The extension marks the posting from this answer.
  it('answers a submission with the verdict, new or on record', async () => {
    expect((await call('POST', '/api/jobs', stale(G(3)))).json).toEqual({
      status: 'queued',
      id: expect.any(Number),
      ghost,
    });
    expect((await call('POST', '/api/jobs', facts(G(1)))).json).toEqual({
      status: 'known',
      id: ghostId,
      ghost,
      jobStatus: 'passed',
    });
  });

  it('lists and counts them on their own, keeping them in their status too', async () => {
    await until(
      () => page('/api/jobs?q=ghost.test'),
      (p) => p.items.length === 3 && settled(p),
    );
    const ghosts = idsOf(await page('/api/jobs?q=ghost.test&ghost=1'));
    expect(ghosts).toHaveLength(2);
    expect(ghosts).toContain(ghostId);
    expect(idsOf(await page('/api/jobs?q=ghost.test&status=passed'))).toContain(ghostId);
    expect((await call('GET', '/api/jobs/counts?q=ghost.test')).json).toMatchObject({
      passed: 3,
      ghost: 2,
    });
    expect((await call('GET', '/api/jobs?ghost=true')).status).toBe(400);
  });

  it('move to dropped while the setting is on, and back when it is off', async () => {
    await call('PATCH', '/api/settings', { ghostAsDropped: true });
    const dropped = await page('/api/jobs?q=ghost.test&status=dropped');
    expect(idsOf(dropped)).toContain(ghostId);
    expect(dropped.items.find((j) => j.id === ghostId)?.reason).toBe('ghost=stale');
    expect(idsOf(await page('/api/jobs?q=ghost.test&status=passed'))).toEqual([plainId]);

    await call('PATCH', '/api/settings', { ghostAsDropped: false });
    expect(idsOf(await page('/api/jobs?q=ghost.test&status=passed'))).toContain(ghostId);
  });

  // Streaming sends a job the moment it settles, ahead of the digest's own check.
  it('keep a likely ghost out of the Telegram stream while the setting is on', async () => {
    const stream = config.telegram.streamEntries;
    vi.mocked(sendEntryTelegram).mockClear().mockResolvedValue(undefined);
    config.telegram.streamEntries = true;
    config.ghostAsDropped = true;
    try {
      await call('POST', '/api/jobs', stale('https://stream.test/jobs/1'));
      await call('POST', '/api/jobs', facts('https://stream.test/jobs/2', 'Streamed role'));
      await until(
        () => page('/api/jobs?q=stream.test'),
        (p) => p.items.length === 2 && settled(p),
      );
      expect(vi.mocked(sendEntryTelegram).mock.calls.map(([entry]) => entry.url)).toEqual([
        'https://stream.test/jobs/2',
      ]);
    } finally {
      config.telegram.streamEntries = stream;
      config.ghostAsDropped = false;
    }
  });
});

describe('the second look', () => {
  const HOUR = 3_600_000;
  const SITE = 'www.linkedin.com';
  const URL = 'https://www.linkedin.com/jobs/view/91/';

  it('names notified postings of the site, records what it found, and knows no other job', async () => {
    const now = Date.now();
    const posted = new Date(now - 4 * HOUR).toISOString();
    const id = (
      await call('POST', '/api/jobs', { ...facts(URL, 'Fresh role'), site: SITE, posted })
    ).json.id as number;
    await until(() => page('/api/jobs?q=Fresh role'), settled);
    // Submitted this instant: too soon for a closure to show.
    expect((await call('GET', `/api/rechecks?site=${SITE}`)).json).toEqual([]);
    getDb()
      .prepare('UPDATE jobs SET created_at = ? WHERE id = ?')
      .run(now - 3 * HOUR, id);
    expect((await call('GET', `/api/rechecks?site=${SITE}`)).json).toEqual([{ id, url: URL }]);
    expect((await call('GET', '/api/rechecks')).status).toBe(400);

    expect((await call('POST', `/api/jobs/${id}/recheck`, { closed: true })).status).toBe(204);
    expect(onRechecked).toHaveBeenCalledWith(id);
    expect((await page('/api/jobs?q=Fresh role')).items[0]?.ghost).toEqual({
      verdict: 'ghost',
      signals: [{ id: 'closed', detail: expect.stringMatching(/^within \d hours of posting$/) }],
    });
    expect((await call('GET', `/api/rechecks?site=${SITE}`)).json).toEqual([]);

    expect((await call('POST', '/api/jobs/999999/recheck', { closed: false })).status).toBe(404);
    expect((await call('POST', `/api/jobs/${id}/recheck`, { closed: 'yes' })).status).toBe(400);
    expect((await call('POST', '/api/jobs/x/recheck', { closed: true })).status).toBe(400);
  });
});

describe('the ATS board registry', () => {
  it('registers boards once, lists them, and records how each read went', async () => {
    const acme = { provider: 'lever', token: 'acme' };
    const beta = { provider: 'greenhouse', token: 'beta' };
    const unread = { lastPolledAt: 0, misses: 0, etag: null };
    expect((await call('POST', '/api/ats/boards', { boards: [acme, beta] })).json).toEqual({
      added: 2,
    });
    expect((await call('POST', '/api/ats/boards', { boards: [acme] })).json).toEqual({ added: 0 });
    expect((await call('GET', '/api/ats/boards')).json).toEqual([
      { ...beta, ...unread },
      { ...acme, ...unread },
    ]);

    const read = { ...acme, lastPolledAt: 5, misses: 1, etag: 'W/"v1"' };
    expect((await call('PUT', '/api/ats/boards', { boards: [read] })).status).toBe(204);
    expect((await call('GET', '/api/ats/boards')).json).toEqual([{ ...beta, ...unread }, read]);

    expect(
      (await call('POST', '/api/ats/boards', { boards: [{ provider: 'lever' }] })).status,
    ).toBe(400);
    expect((await call('PUT', '/api/ats/boards', { boards: [acme] })).status).toBe(400);
  });
});

// A sweep result that is itself a listing: the next sweeps' link check skips it until it is due.
describe('list pages the fetcher has read', () => {
  const LIST = 'https://jobs.example.org/join-us/';
  const unseen = async (): Promise<unknown> =>
    (await call('POST', '/api/links', { urls: [LIST] })).json;

  it('skips a recorded page in the link check until the recheck interval has passed', async () => {
    const record = await call('POST', '/api/list-pages', { urls: [`${LIST}?utm_source=g`] });
    expect([record.status, record.json]).toEqual([204, null]);
    expect(await unseen()).toEqual({ unseen: [] });
    expect((await call('GET', '/api/urls')).json).toContain(LIST);
  });

  it('hands a page read longer ago than the recheck interval to the link check again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - LIST_PAGE_RECHECK_DAYS * 86_400_000 });
    try {
      await call('POST', '/api/list-pages', { urls: [LIST] });
    } finally {
      vi.useRealTimers();
    }
    expect(await unseen()).toEqual({ unseen: [LIST] });
    expect((await call('GET', '/api/urls')).json).not.toContain(LIST);
  });

  it('answers 400 to a body that is not a list of URLs', async () => {
    expect((await call('POST', '/api/list-pages', { url: LIST })).status).toBe(400);
    expect((await call('POST', '/api/list-pages', { urls: ['not a url'] })).status).toBe(400);
    expect((await call('POST', '/api/list-pages', { urls: 'x' })).status).toBe(400);
  });
});

describe('validation', () => {
  it('rejects malformed input with a 400 naming the field', async () => {
    expect((await call('POST', '/api/links', { site: 'x' })).status).toBe(400);
    const bad = await call('POST', '/api/jobs', { url: 'ftp://x', site: 'x', text: '' });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/^url: /);
    expect((await call('GET', '/api/jobs?status=bogus')).status).toBe(400);
    expect((await call('GET', '/api/jobs?limit=0')).status).toBe(400);
    expect((await call('GET', '/api/jobs?before=abc')).status).toBe(400);
  });
});

describe('an API whose store is still starting', () => {
  let startingApp: App;
  let startingServer: Server;
  let startingBase: string;

  beforeAll(async () => {
    startingApp = createApp({}, { isStarting: true });
    await new Promise<void>((resolve) => {
      startingServer = startingApp.createServer().listen(0, '127.0.0.1', () => resolve());
    });
    const { port } = startingServer.address() as { port: number };
    startingBase = `http://127.0.0.1:${port}`;
  });

  afterAll(() => new Promise<void>((resolve) => startingServer.close(() => resolve())));

  const ask = (method: string, path: string) =>
    fetch(`${startingBase}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body:
        method === 'POST' ? JSON.stringify(facts('https://example.com/jobs/starting')) : undefined,
    });

  it('says it is starting, refuses every other API route, and still serves the dashboard', async () => {
    const health = await ask('GET', '/api/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, starting: true });
    for (const [method, path] of [
      ['GET', '/api/jobs'],
      ['POST', '/api/jobs'],
      ['GET', '/api/settings'],
    ]) {
      expect((await ask(method, path)).status, `${method} ${path}`).toBe(503);
    }
    // The bundle, or the note that it is not built: either way the page, not the refusal.
    expect(await (await ask('GET', '/')).text()).toMatch(/<!doctype html>|Dashboard not built/i);
  });

  it('answers as usual once it has finished starting', async () => {
    startingApp.finishStarting();
    expect(await (await ask('GET', '/api/health')).json()).toMatchObject({
      ok: true,
      starting: false,
    });
    expect((await ask('GET', '/api/jobs')).status).toBe(200);
  });
});

describe('health', () => {
  it('answers ok with the degraded sites', async () => {
    expect((await call('GET', '/api/health')).json).toEqual({
      ok: true,
      starting: false,
      degraded: [],
      threshold: expect.any(Number),
      maxAgeDays: expect.any(Number),
      modelOutage: null,
      needsSetup: false,
    });
  });

  it('asks for setup while the model is in use and no key is stored, and stops once one is', async () => {
    const needsSetup = async () => ((await call('GET', '/api/health')).json as Health).needsSetup;
    const storedKey = config.openrouter.apiKey;
    vi.mocked(llmInUse).mockReturnValue(true);
    try {
      config.openrouter.apiKey = '';
      expect(await needsSetup()).toBe(true);
      config.openrouter.apiKey = 'sk-or-stored';
      expect(await needsSetup()).toBe(false);
    } finally {
      config.openrouter.apiKey = storedKey;
      vi.mocked(llmInUse).mockReturnValue(false);
    }
    expect(await needsSetup()).toBe(false);
  });

  it('reports the model as down once jobs in a row went unanswered, with why', async () => {
    noteModelError('OpenRouter timed out after 120s (model z-ai/glm-5.3-flash) — no response');
    [901, 902].forEach((id) => noteUnansweredJob(id, { now: 1_700_000_000_000 }));
    try {
      expect(((await call('GET', '/api/health')).json as Health).modelOutage).toEqual({
        since: 1_700_000_000_000,
        jobs: 2,
        lastError: 'OpenRouter timed out after 120s (model z-ai/glm-5.3-flash) — no response',
      });
    } finally {
      clearModelOutage();
    }
    expect(((await call('GET', '/api/health')).json as Health).modelOutage).toBeNull();
  });
});

describe('site health', () => {
  it('reports every site the window or the health file knows', async () => {
    const text = 'React body '.repeat(100);
    const posted = await call('POST', '/api/jobs', {
      ...facts('https://parsed.test/jobs/1'),
      site: 'parsed.test',
      text,
      description: text,
    });
    expect(posted.status).toBe(202);

    const report = (await call('GET', '/api/site-health?days=0')).json as SiteReport[];
    expect(report.find((r) => r.site === 'quiet.test')).toMatchObject({
      total: 0,
      problems: [SITE_PROBLEMS.noJobLinks],
      listing: { zeroRuns: 5, lastLinks: 40 },
    });
    expect(report.find((r) => r.site === 'parsed.test')).toMatchObject({
      total: 1,
      parsed: 1,
      problems: [],
      listing: null,
    });
    expect((await call('GET', '/api/site-health?days=abc')).status).toBe(400);
  });

  it('names the handlers whose fields stopped parsing, and only the drifted fields', async () => {
    expect((await call('GET', '/api/handler-health')).json).toEqual([
      {
        handler: 'lever',
        fields: [
          {
            field: 'company',
            required: true,
            missed: 9,
            missedRuns: 2,
            since: '2026-10-03T08:00:00.000Z',
            hitRate: 1,
          },
        ],
      },
    ]);
  });
});

describe('live updates', () => {
  const socketUrl = (path: string) => `${base.replace(/^http/, 'ws')}${path}`;

  it('pushes job events to every open dashboard', async () => {
    const dashboards = (
      await Promise.all([
        connect(socketUrl('/api/events'), base),
        connect(socketUrl('/api/events'), base),
      ])
    ).map(openedOf);
    const job = { id: 7, status: 'passed' } as Job;
    app.broadcast({ type: 'upsert', job });
    app.broadcast({ type: 'remove', id: 7 });
    for (const dashboard of dashboards) {
      expect(await dashboard.until((m) => m.length === 2)).toEqual([
        { type: 'upsert', job },
        { type: 'remove', id: 7 },
      ]);
      dashboard.close();
    }
  });

  it('refuses a socket a page on another origin opens', async () => {
    expect(await connect(socketUrl('/api/events'), 'https://evil.example')).toEqual({
      refused: 403,
    });
    expect(await connect(socketUrl('/api/events'), 'null')).toEqual({ refused: 403 });
    // The same host on another port is another origin: some other local app's page.
    const otherPort = base.replace(/:\d+$/, ':1');
    expect(await connect(socketUrl('/api/events'), otherPort)).toEqual({ refused: 403 });
  });

  it('lets a client that names no page open one', async () => {
    openedOf(await connect(socketUrl('/api/events'))).close();
  });

  it('refuses a socket on a path that streams nothing', async () => {
    expect(await connect(socketUrl('/api/jobs'), base)).toEqual({ refused: 404 });
  });

  // An absolute-form target that is not a URL threw inside the upgrade handler, and the
  // throw ended the API: one request from anything that could reach the port.
  it('refuses a handshake whose target is not a URL, and keeps serving', async () => {
    expect(await sendRawHandshake(base, 'http://a:b/api/events')).toBe('HTTP/1.1 400 Bad Request');
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });

  it('cuts off a socket that sends more than a dashboard ever would, and keeps serving', async () => {
    const chatty = openedOf(await connect(socketUrl('/api/events'), base));
    chatty.send('x'.repeat(2048));
    expect(await chatty.closed).toBe(1009);
    openedOf(await connect(socketUrl('/api/events'), base)).close();
  });

  it('leaves an upgrade that is not a WebSocket, such as h2c, to the app', async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const headers = {
        connection: 'Upgrade, HTTP2-Settings',
        upgrade: 'h2c',
        'http2-settings': '',
      };
      http
        .get(`${base}/api/health`, { headers }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on('error', reject);
    });
    expect(status).toBe(200);
  });
});

describe('cross-origin access', () => {
  it('is granted to browser extensions and nobody else', async () => {
    const ext = await call('OPTIONS', '/api/jobs', undefined, { origin: 'chrome-extension://abc' });
    expect(ext.status).toBe(204);
    expect(ext.headers.get('access-control-allow-origin')).toBe('chrome-extension://abc');
    const web = await call('OPTIONS', '/api/jobs', undefined, { origin: 'https://evil.example' });
    expect(web.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('settings', () => {
  it('reads the live values and never the secrets', async () => {
    const { status, json } = await call('GET', '/api/settings');
    expect(status).toBe(200);
    expect(json).toMatchObject({ maxAgeDays: config.maxAgeDays, openrouterApiKey: '' });
    expect(json).toHaveProperty('secretsSet');
  });

  it('applies a patch to the running config and answers with the new state', async () => {
    const { status, json } = await call('PATCH', '/api/settings', {
      maxAgeDays: 12,
      keywords: ['svelte'],
      telegramEnabled: false,
    });

    expect(status).toBe(200);
    expect(json).toMatchObject({ maxAgeDays: 12, keywords: ['svelte'] });
    expect(config.maxAgeDays).toBe(12);
    expect(config.keywords).toEqual(['svelte']);
    // The window the job list defaults to is read off the same config.
    expect(((await call('GET', '/api/health')).json as { maxAgeDays: number }).maxAgeDays).toBe(12);
  });

  // The server reads the list and writes it in one step, so a tab holding an older copy
  // cannot drop an entry another tab added.
  it('adds to and removes from one list, keeping what else it holds', async () => {
    await call('PATCH', '/api/settings', { blacklistedCompanies: ['Globex'] });
    const lists = (body: object) => call('POST', '/api/settings/lists', body);

    const added = await lists({ key: 'blacklistedCompanies', add: ['Alation, Inc.'], remove: [] });
    expect(added.status).toBe(200);
    expect((added.json as SettingsView).blacklistedCompanies).toEqual(['Globex', 'Alation, Inc.']);
    expect(config.blacklistedCompanies).toEqual(['Globex', 'Alation, Inc.']);

    const again = await lists({ key: 'blacklistedCompanies', add: ['Alation, Inc.'], remove: [] });
    expect((again.json as SettingsView).blacklistedCompanies).toEqual(['Globex', 'Alation, Inc.']);

    const removed = await lists({
      key: 'blacklistedCompanies',
      add: [],
      remove: ['Alation, Inc.'],
    });
    expect((removed.json as SettingsView).blacklistedCompanies).toEqual(['Globex']);
    expect(config.blacklistedCompanies).toEqual(['Globex']);

    expect((await lists({ key: 'keywords', add: ['x'], remove: [] })).status).toBe(400);
    // A list matches without case, so an entry differing only in case is already there.
    await lists({ key: 'excludedLocations', add: ['Kochi'], remove: [] });
    const twice = await lists({ key: 'excludedLocations', add: ['KOCHI'], remove: [] });
    expect((twice.json as SettingsView).excludedLocations).toEqual(['kochi']);
    await call('PATCH', '/api/settings', { blacklistedCompanies: [], excludedLocations: [] });
  });

  it('names what was wrong and changes nothing', async () => {
    const before = config.maxAgeDays;
    const { status, json } = await call('PATCH', '/api/settings', { maxAgeDays: -3 });

    expect(status).toBe(400);
    expect((json as { error: string }).error).toContain('maxAgeDays');
    expect(config.maxAgeDays).toBe(before);
  });

  it('keeps a secret the patch leaves out', async () => {
    await call('PATCH', '/api/settings', { openrouterApiKey: 'sk-kept' });
    await call('PATCH', '/api/settings', { maxAgeDays: 9 });

    const { json } = await call('GET', '/api/settings');
    expect((json as { secretsSet: Record<string, boolean> }).secretsSet.openrouterApiKey).toBe(
      true,
    );
    expect(config.openrouter.apiKey).toBe('sk-kept');
    expect(JSON.stringify(json)).not.toContain('sk-kept');
  });

  // Node's fetch refuses such a key in a header with an error quoting it whole.
  it('stores no API key holding a space or a line break', async () => {
    for (const openrouterApiKey of ['sk-or-a\nb', 'sk-or-a b']) {
      const { status, json } = await call('PATCH', '/api/settings', { openrouterApiKey });
      expect(status).toBe(400);
      expect((json as { error: string }).error).toContain('openrouterApiKey');
    }
    expect(config.openrouter.apiKey).toBe('sk-kept');
  });

  it('applies a key that used to live in .env through the same route, typed', async () => {
    const { status, json } = await call('PATCH', '/api/settings', {
      scrapeWorkers: 5,
      botBypassMode: 'off',
      chromeCdpUrl: 'http://127.0.0.1:1',
    });

    expect(status).toBe(200);
    expect(json).toMatchObject({ scrapeWorkers: 5, botBypassMode: 'off' });
    expect(config.scrapeWorkers).toBe(5);
    expect(config.botBypass.mode).toBe('off');
    expect(config.chromeCdpUrl).toBe('http://127.0.0.1:1');

    const refused = await call('PATCH', '/api/settings', { botBypassMode: 'sometimes' });
    expect(refused.status).toBe(400);
    expect(config.botBypass.mode).toBe('off');
  });
});

describe('the fetch schedule', () => {
  const fileText = () => fs.readFileSync(settingsFile, 'utf8');

  it('reads the default: hourly, paused', async () => {
    const { status, json } = await call('GET', '/api/fetch/schedule');
    expect(status).toBe(200);
    expect(json).toEqual({ everyMinutes: 60, enabled: false, nextRunAt: null });
  });

  it('refuses an interval under 15 min, over a day or not whole, and leaves the file alone', async () => {
    const before = fileText();
    for (const everyMinutes of [14, 1441, 1.5]) {
      const { status, json } = await call('PUT', '/api/fetch/schedule', {
        everyMinutes,
        enabled: true,
      });
      expect(status).toBe(400);
      expect((json as { error: string }).error).toContain('everyMinutes');
    }
    expect(fileText()).toBe(before);
  });

  it('saves both keys, arms the interval and answers the next run', async () => {
    const pressed = Date.now();
    const put = await call('PUT', '/api/fetch/schedule', { everyMinutes: 1440, enabled: true });
    expect(put.status).toBe(200);
    const saved = put.json as FetchSchedule;
    expect(saved).toMatchObject({ everyMinutes: 1440, enabled: true });
    expect(saved.nextRunAt).toBeGreaterThanOrEqual(pressed + 1440 * 60_000);

    expect(fileText()).toMatch(/"FETCH_EVERY_MINUTES": 1440/);
    expect(fileText()).toMatch(/"FETCH_SCHEDULE_ENABLED": true/);
    expect((await call('GET', '/api/fetch/schedule')).json).toEqual(saved);

    const paused = await call('PUT', '/api/fetch/schedule', { everyMinutes: 1440, enabled: false });
    expect(paused.json).toEqual({ everyMinutes: 1440, enabled: false, nextRunAt: null });
  });

  it('re-arms after a settings save', async () => {
    await call('PATCH', '/api/settings', { fetchEveryMinutes: 240, fetchScheduleEnabled: true });
    const { json } = await call('GET', '/api/fetch/schedule');
    expect(json).toMatchObject({ everyMinutes: 240, enabled: true });
    await call('PATCH', '/api/settings', { fetchScheduleEnabled: false });
  });

  // It starts paid runs, so it takes the run control's guard.
  it('refuses a write that is not JSON, like POST /api/fetch/run', async () => {
    const { status } = await call('PUT', '/api/fetch/schedule', undefined, {
      'content-type': 'text/plain',
    });
    expect(status).toBe(415);
  });
});

// The API has no auth, so whoever reaches it could point a stored secret at their own server.
describe('the browser container', () => {
  const setMode = (browserContainer: string) =>
    call('PATCH', '/api/settings', { browserContainer });

  beforeEach(async () => {
    await setMode('off');
    vi.mocked(startBrowserContainerRefresh).mockClear();
    vi.mocked(readBrowserContainerStatus).mockClear();
  });
  afterAll(() => setMode('off'));

  it('GET answers the status, through the read that starts a first check', async () => {
    const { status, json } = await call('GET', '/api/browser-container');
    expect(status).toBe(200);
    expect(json).toEqual(containerStatus);
    expect(readBrowserContainerStatus).toHaveBeenCalledTimes(1);
  });

  it('POST build is a 400 while the setting is off, and starts nothing', async () => {
    const { status, json } = await call('POST', '/api/browser-container/build', {});
    expect(status).toBe(400);
    expect(json.error).toMatch(/off/);
    expect(startBrowserContainerRefresh).not.toHaveBeenCalled();
  });

  it('POST build starts a check and build, answering 202 with the status', async () => {
    await setMode('nvidia');
    vi.mocked(startBrowserContainerRefresh).mockClear();
    const { status, json } = await call('POST', '/api/browser-container/build', {});
    expect(status).toBe(202);
    expect(json).toEqual(containerStatus);
    expect(startBrowserContainerRefresh).toHaveBeenCalledTimes(1);
  });

  it('POST build wants a JSON body: a first build downloads gigabytes', async () => {
    await setMode('nvidia');
    vi.mocked(startBrowserContainerRefresh).mockClear();
    const { status } = await call('POST', '/api/browser-container/build');
    expect(status).toBe(415);
    expect(startBrowserContainerRefresh).not.toHaveBeenCalled();
  });

  it('a save from off to a GPU starts the check once; saving the same GPU again does not', async () => {
    expect((await setMode('nvidia')).status).toBe(200);
    expect(startBrowserContainerRefresh).toHaveBeenCalledTimes(1);
    await setMode('nvidia');
    await call('PATCH', '/api/settings', { maxAgeDays: 9 });
    expect(startBrowserContainerRefresh).toHaveBeenCalledTimes(1);
    await setMode('amd');
    expect(startBrowserContainerRefresh).toHaveBeenCalledTimes(2);
  });

  it('a save back to off starts nothing', async () => {
    await setMode('nvidia');
    vi.mocked(startBrowserContainerRefresh).mockClear();
    await setMode('off');
    expect(startBrowserContainerRefresh).not.toHaveBeenCalled();
  });

  describe('POST start, which the dashboard calls before it opens the view', () => {
    const start = (body: unknown = {}) => call('POST', '/api/browser-container/start', body);
    const setState = (state: BrowserContainerStatus['state']) =>
      vi.mocked(readBrowserContainerStatus).mockReturnValue({ ...containerStatus, state });

    beforeEach(async () => {
      await setMode('nvidia');
      setState('ready');
      vi.mocked(startBrowserContainer).mockClear().mockResolvedValue(undefined);
    });
    afterAll(() => {
      vi.mocked(getBrowserContainerStatus).mockReturnValue(containerStatus);
      vi.mocked(readBrowserContainerStatus).mockReturnValue(containerStatus);
    });

    it('is a 400 while the setting is off, and starts nothing', async () => {
      await setMode('off');
      const { status, json } = await start();
      expect(status).toBe(400);
      expect(json.error).toMatch(/off/);
      expect(startBrowserContainer).not.toHaveBeenCalled();
    });

    it('is a 409 naming the state until the image is ready, and starts nothing', async () => {
      for (const state of ['checking', 'building', 'missing', 'failed'] as const) {
        setState(state);
        const { status, json } = await start();
        expect(status).toBe(409);
        expect(json.error).toContain(state);
      }
      expect(startBrowserContainer).not.toHaveBeenCalled();
    });

    it('reads the status as GET does, so a mode set by hand in the file gets its check started', async () => {
      // No check has run for a hand-set mode, so the stored status still reads off.
      vi.mocked(getBrowserContainerStatus).mockReturnValue({ ...containerStatus, state: 'off' });
      setState('checking');
      vi.mocked(readBrowserContainerStatus).mockClear();
      const { status, json } = await start();
      expect(status).toBe(409);
      expect(json.error).toContain('checking');
      expect(readBrowserContainerStatus).toHaveBeenCalledTimes(1);
      expect(startBrowserContainer).not.toHaveBeenCalled();
    });

    it('answers 204 only once the container is up', async () => {
      let finishStart = (): void => {};
      vi.mocked(startBrowserContainer).mockImplementationOnce(
        () => new Promise<void>((resolve) => (finishStart = resolve)),
      );
      let answered = false;
      const response = start().finally(() => {
        answered = true;
      });
      await vi.waitFor(() => expect(startBrowserContainer).toHaveBeenCalledTimes(1));
      expect(answered).toBe(false);
      finishStart();
      const { status, json } = await response;
      expect(status).toBe(204);
      expect(json).toBeNull();
    });

    it('is a 500 carrying the reason when the start fails', async () => {
      vi.mocked(startBrowserContainer).mockRejectedValueOnce(new Error('neko did not answer'));
      const { status, json } = await start();
      expect(status).toBe(500);
      expect(json).toEqual({ error: 'neko did not answer' });
    });

    it('wants a JSON body, as build does: it starts a process', async () => {
      const { status } = await call('POST', '/api/browser-container/start');
      expect(status).toBe(415);
      expect(startBrowserContainer).not.toHaveBeenCalled();
    });
  });
});

describe('settings: where a stored secret is sent', () => {
  const OLD_URL = 'https://openrouter.example/api';
  const EVIL_URL = 'https://evil.example/api';

  const readView = async () => (await call('GET', '/api/settings')).json as SettingsView;
  const errorOf = (json: unknown) => (json as { error: string }).error;

  beforeEach(async () => {
    const seeded = await call('PATCH', '/api/settings', {
      openrouterApiKey: 'sk-stored',
      openrouterUrl: OLD_URL,
      smtpPass: 'app-password',
      smtpHost: 'smtp.gmail.com',
      smtpPort: 587,
      smtpSecure: false,
      maxAgeDays: 7,
    });
    expect(seeded.status).toBe(200);
  });

  it('refuses a new OpenRouter URL without the key, and keeps the old one in file and config', async () => {
    const { status, json } = await call('PATCH', '/api/settings', { openrouterUrl: EVIL_URL });

    expect(status).toBe(400);
    expect(errorOf(json)).toContain('OPENROUTER_URL');
    expect(config.openrouter.url).toBe(OLD_URL);
    // GET reloads settings.jsonc first, so this reads the file as well as the live config.
    expect((await readView()).openrouterUrl).toBe(OLD_URL);
    expect(fs.readFileSync(settingsFile, 'utf8')).not.toContain(EVIL_URL);
  });

  it('takes a new OpenRouter URL when the key comes in the same save', async () => {
    const { status } = await call('PATCH', '/api/settings', {
      openrouterUrl: EVIL_URL,
      openrouterApiKey: 'sk-retyped',
    });

    expect(status).toBe(200);
    expect(config.openrouter.url).toBe(EVIL_URL);
    expect(config.openrouter.apiKey).toBe('sk-retyped');
  });

  it("takes the dashboard's whole-form save, which leaves an unedited secret out", async () => {
    const view = await readView();
    const { secretsSet: _set, ...form } = view;
    for (const key of SECRET_KEYS) delete form[key];

    const { status } = await call('PATCH', '/api/settings', { ...form, maxAgeDays: 11 });

    expect(status).toBe(200);
    expect(config.maxAgeDays).toBe(11);
    expect(config.openrouter.apiKey).toBe('sk-stored');
  });

  it('applies nothing from a refused save, not even its harmless fields', async () => {
    const { status } = await call('PATCH', '/api/settings', {
      openrouterUrl: EVIL_URL,
      maxAgeDays: 30,
    });

    expect(status).toBe(400);
    expect(config.maxAgeDays).toBe(7);
    expect((await readView()).maxAgeDays).toBe(7);
  });

  it('refuses a new SMTP host without the password, and takes it with the password', async () => {
    const refused = await call('PATCH', '/api/settings', { smtpHost: 'smtp.evil.example' });
    expect(refused.status).toBe(400);
    expect(errorOf(refused.json)).toContain('SMTP_HOST');
    expect(config.smtp.host).toBe('smtp.gmail.com');

    const taken = await call('PATCH', '/api/settings', {
      smtpHost: 'smtp.fastmail.example',
      smtpPass: 'new-app-password',
    });
    expect(taken.status).toBe(200);
    expect(config.smtp.host).toBe('smtp.fastmail.example');
  });

  it('takes a new URL when no key is stored, since there is nothing to send', async () => {
    expect((await call('PATCH', '/api/settings', { openrouterApiKey: '' })).status).toBe(200);

    const { status } = await call('PATCH', '/api/settings', { openrouterUrl: EVIL_URL });

    expect(status).toBe(200);
    expect(config.openrouter.url).toBe(EVIL_URL);
  });

  it('names a destination for every secret', () => {
    expect(Object.keys(SECRET_DESTINATIONS).sort()).toEqual([...SECRET_KEYS].sort());
  });

  /** A valid value other than `current`, of the same type. */
  const changedValue = (current: unknown): unknown => {
    if (typeof current === 'boolean') return !current;
    if (typeof current === 'number') return current + 1;
    return 'https://changed.example';
  };

  for (const secret of SECRET_KEYS) {
    for (const destination of SECRET_DESTINATIONS[secret]) {
      it(`guards ${secret} against a change to ${destination}`, async () => {
        await call('PATCH', '/api/settings', { [secret]: 'stored-secret' });
        const current = (await readView())[destination as SettingKey];
        const next = changedValue(current);

        const refused = await call('PATCH', '/api/settings', { [destination]: next });
        expect(refused.status).toBe(400);
        expect(errorOf(refused.json)).toContain(ENV_KEYS[destination]);
        expect((await readView())[destination]).toEqual(current);

        const taken = await call('PATCH', '/api/settings', {
          [destination]: next,
          [secret]: 'retyped-secret',
        });
        expect(taken.status).toBe(200);
        expect((await readView())[destination]).toEqual(next);
      });
    }
  }
});

describe('job sites in settings', () => {
  it('saves them with their comments, where the next run is handed them', async () => {
    const jobSites =
      '// Boards that need no login.\nhttps://a.example/jobs\n\n// https://off.example/jobs';
    const { status, json } = await call('PATCH', '/api/settings', { jobSites });

    expect(status).toBe(200);
    expect((json as { jobSites: string }).jobSites).toBe(jobSites);
    // The Run button starts the fetcher with this process's environment.
    expect(process.env.JOB_SITES).toBe(jobSites);
  });

  // A form seeded from the copy the API started with would write that copy back on save.
  it('shows a hand edit to the file, made while the API runs', async () => {
    fs.writeFileSync(
      settingsFile,
      JSON.stringify({ JOB_SITES: ['// edited by hand', 'https://hand.example/jobs'] }),
    );
    const { json } = await call('GET', '/api/settings');

    expect((json as { jobSites: string }).jobSites).toBe(
      '// edited by hand\nhttps://hand.example/jobs',
    );
    expect(config.jobSites).toBe('// edited by hand\nhttps://hand.example/jobs');
  });

  it('names a line that is not a web address and saves nothing', async () => {
    const before = config.jobSites;
    const { status, json } = await call('PATCH', '/api/settings', {
      jobSites: 'https://a.example/jobs\njavascript:alert(1)',
    });

    expect(status).toBe(400);
    expect((json as { error: string }).error).toBe(
      'jobSites: line 2 is not a web address: javascript:alert(1)',
    );
    expect(config.jobSites).toBe(before);
  });
});

describe('the Settings connection test', () => {
  const post = (body: unknown, contentType = 'application/json') =>
    fetch(`${base}/api/settings/test-model`, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: JSON.stringify(body),
    });

  it("asks the form's model with the key typed there, or the stored one", async () => {
    const res = await post({ model: 'z-ai/glm-5.3-flash', apiKey: 'sk-typed' });
    expect(await res.json()).toEqual({ ok: true, ms: 4 });
    expect(testModelConnection).toHaveBeenLastCalledWith('z-ai/glm-5.3-flash', 'sk-typed');

    await post({ model: 'z-ai/glm-5.3-flash' });
    expect(testModelConnection).toHaveBeenLastCalledWith('z-ai/glm-5.3-flash', undefined);
  });

  it('passes on what the provider answered', async () => {
    expect(await (await post({ model: 'bad/model' })).json()).toEqual({
      ok: false,
      ms: 4,
      error: '400: bad/model is not a valid model ID',
    });
  });

  // It spends a fraction of a cent: a page on another site must not be able to call it.
  it('wants a JSON body and a model', async () => {
    expect((await post({ model: 'z-ai/glm-5.3-flash' }, 'text/plain')).status).toBe(415);
    expect((await post({})).status).toBe(400);
  });

  it('asks nothing with a typed key that holds a line break', async () => {
    vi.mocked(testModelConnection).mockClear();
    expect((await post({ model: 'z-ai/glm-5.3-flash', apiKey: 'sk-or-a\nb' })).status).toBe(400);
    expect(testModelConnection).not.toHaveBeenCalled();
  });
});

describe('the setup draft', () => {
  const post = (body: unknown, contentType = 'application/json') =>
    fetch(`${base}/api/settings/draft`, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: JSON.stringify(body),
    });
  const brief = 'A remote product manager role at a startup, English, anywhere in Europe.';

  it('hands the brief to the model and the draft back, saving nothing', async () => {
    const before = config.keywords;
    const res = await post({ brief });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { relevantAreas: string[] }).relevantAreas).toEqual(['product']);
    expect(draftSearchSettings).toHaveBeenLastCalledWith(brief);
    expect(config.keywords).toBe(before);
  });

  it("answers 502 with the model's failure", async () => {
    const res = await post({ brief: `${brief} refuse` });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'OpenRouter 401: No auth credentials found' });
  });

  // It spends a model call: a page on another site must not be able to make one.
  it('wants a JSON body and a brief of some length', async () => {
    expect((await post({ brief }, 'text/plain')).status).toBe(415);
    expect((await post({ brief: 'react' })).status).toBe(400);
  });
});

describe('the settings form options', () => {
  it('names the monitors the sweep window can be pinned to', async () => {
    const { status, json } = await call('GET', '/api/monitors');
    expect(status).toBe(200);
    expect(json).toEqual({
      monitors: [{ index: 0, name: 'eDP-1', width: 1920, height: 1080, x: 0, y: 0 }],
      note: null,
    });
  });

  it('suggests languages the detectors know and places on record', async () => {
    const { status, json } = await call('GET', '/api/options');
    const body = json as { languages: string[]; locations: string[]; companies: string[] };

    expect(status).toBe(200);
    expect(body.languages).toContain('English');
    expect(body.locations).toContain('Georgia');
    expect(new Set(body.locations).size).toBe(body.locations.length);
  });

  it('suggests every company it has seen, and no blanks', async () => {
    await call('POST', '/api/jobs', {
      ...facts('https://options.test/jobs/1', 'Role at a known company'),
      company: 'Acme Robotics',
    });
    await until(
      () => page('/api/jobs?q=options.test'),
      (p) => p.items.length === 1 && settled(p),
    );

    const body = (await call('GET', '/api/options')).json as { companies: string[] };
    expect(body.companies).toContain('Acme Robotics');
    expect(body.companies).not.toContain('');
  });
});

// The extension cannot carry the city list, so it asks how the classifier reads each card's place.
describe('place verdicts', () => {
  const judge = (places: string[], allowedLocations: string[], excludedLocations: string[] = []) =>
    call('POST', '/api/places', { places, allowedLocations, excludedLocations });

  it('reads each place by the city list, against the lists the caller sends', async () => {
    const { status, json } = await judge(
      ['Ramat Gan', 'Batumi', 'Bengaluru', 'Remote'],
      ['tbilisi', 'georgia'],
      ['india', 'ukraine'],
    );
    expect(status).toBe(200);
    expect(json).toEqual({
      verdicts: [
        { place: 'Ramat Gan', allowed: 'not-allowed', excluded: 'not-excluded' },
        { place: 'Batumi', allowed: 'allowed', excluded: 'not-excluded' },
        { place: 'Bengaluru', allowed: 'not-allowed', excluded: 'excluded' },
        { place: 'Remote', allowed: 'uncertain', excluded: 'not-excluded' },
      ],
    });

    expect((await judge(['Ramat Gan', 'Batumi'], ['israel'])).json).toEqual({
      verdicts: [
        { place: 'Ramat Gan', allowed: 'allowed', excluded: 'not-excluded' },
        { place: 'Batumi', allowed: 'not-allowed', excluded: 'not-excluded' },
      ],
    });
  });

  it('answers 400 for a body that lists no places', async () => {
    const bad = await call('POST', '/api/places', { allowedLocations: [], excludedLocations: [] });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/^places: /);
  });
});
