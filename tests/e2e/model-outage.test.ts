/**
 * A model that stops answering, against a real API process: its worker, its fetch
 * run control and the dashboard over it, with a stand-in for OpenRouter on
 * localhost that answers or never does. `pnpm test:e2e`.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FetchRunState, Health, Job, JobsPage } from '@jobbot/api/contract';
import { createTestServer } from './server.js';
import type { TestServer } from './server.js';
import { resetPitfalls, WALLED_POSTING } from './scenarios/pitfalls.js';
import {
  fetchLog,
  modelEnv,
  openPage,
  startApi,
  startDashboard,
  startFakeModel,
  startSuiteBrowser,
  waitFor,
} from './harness.js';
import type { Api, SuiteBrowser } from './harness.js';

let server: TestServer;
/** Where fetch runs go. A run closes every tab in it, at its start and its end. */
let runBrowser: SuiteBrowser;
/** Where the dashboard is read, out of reach of a run's tab reset. */
let viewer: SuiteBrowser;
let api: Api;
/** Undone in reverse after each test, so nothing a test started outlives it. */
const undo: Array<() => unknown> = [];

beforeAll(async () => {
  [server, runBrowser, viewer] = await Promise.all([
    createTestServer(),
    startSuiteBrowser(),
    startSuiteBrowser(),
  ]);
});

afterAll(async () => {
  await Promise.all([runBrowser?.stop(), viewer?.stop()]);
  await server?.close();
});

afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const submitPosting = (n: number) =>
  fetch(`${api.url}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      url: `https://example.com/jobs/${n}`,
      site: 'example',
      title: `React developer ${n}`,
      text: 'Remote React developer, TypeScript.',
    }),
  });

const jobs = async (): Promise<Job[]> =>
  (await api.json<JobsPage>('/api/jobs?limit=200&days=0')).items;

const statusOf = (all: Job[], n: number) =>
  all.find((j) => j.url === `https://example.com/jobs/${n}`)?.status;

const runEnded = () =>
  waitFor(
    () => api.json<FetchRunState>('/api/fetch/run'),
    (run) => run.outcome !== 'running',
    240_000,
  );

describe('a model that misses one answer', () => {
  it('classifies the job on the next try, and raises no alert', async () => {
    const model = await startFakeModel();
    undo.push(() => model.close());
    model.stallNext(1);
    api = await startApi(runBrowser, modelEnv(model));
    undo.push(() => api.stop());

    await submitPosting(1);
    await waitFor(jobs, (all) => statusOf(all, 1) === 'passed', 90_000);

    expect(model.calls).toHaveLength(2);
    expect((await api.json<Health>('/api/health')).modelOutage).toBeNull();
  }, 120_000);
});

// 2026-09-28: a model name OpenRouter does not know failed every call, one posting reached the
// model in a whole run, and two in a row never came. The Log was open, which was suspected too.
describe('a model name OpenRouter does not know', () => {
  it('stops the run at the first job, over an open Log', async () => {
    resetPitfalls();
    const model = await startFakeModel();
    undo.push(() => model.close());
    model.setUnknown(true);

    const sitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-e2e-sites-'));
    undo.push(() => fs.rmSync(sitesDir, { recursive: true, force: true }));
    const sitesFile = path.join(sitesDir, 'sites.json');
    fs.writeFileSync(sitesFile, JSON.stringify([`${server.url}/pitfalls/challenge/jobs`]));
    api = await startApi(runBrowser, {
      ...modelEnv(model),
      SITES_FILE: sitesFile,
      BOT_MANUAL_TIMEOUT_MS: '240000',
    });
    undo.push(() => api.stop());
    undo.push(async () => {
      await fetch(`${api.url}/api/fetch/run`, { method: 'DELETE' });
      await runEnded();
    });
    const dashboard = await startDashboard(api.url);
    undo.push(() => dashboard.close());
    const page = await openPage(viewer.profileDir, dashboard.url);
    undo.push(() => page.close());

    await fetch(`${api.url}/api/fetch/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });
    // The Log opens once the run has written a line.
    const logButton = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Log')`;
    await waitFor(() => page.evaluate<boolean>(`Boolean(${logButton})`), Boolean, 30_000);
    await page.evaluate(`${logButton}.click()`);
    const logOpen = `Boolean(document.querySelector('dialog[open][aria-label="Fetch run output"]'))`;
    expect(await waitFor(() => page.evaluate<boolean>(logOpen), Boolean, 5_000)).toBe(true);

    await submitPosting(1);
    const { modelOutage } = await waitFor(
      () => api.json<Health>('/api/health'),
      (health) => health.modelOutage !== null,
      60_000,
    );
    expect(modelOutage).toMatchObject({
      jobs: 1,
      lastError: expect.stringContaining('not a valid model ID'),
    });
    // The run this outage stops declares itself active as it starts. In 1 run of 4 on 2026-09-29
    // that report reached the API after the refusal, which cleared the outage and asked posting 1
    // again. Sent here after it every time: a run launched before the outage is not the go-ahead.
    const { startedAt } = await api.json<FetchRunState>('/api/fetch/run');
    await fetch(`${api.url}/api/fetch/state`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ active: true, startedAt }),
    });
    expect((await api.json<Health>('/api/health')).modelOutage).toEqual(modelOutage);
    // One call: a refusal is the same answer every time, and the run it stops asks nothing more.
    expect(model.calls).toEqual(['https://example.com/jobs/1']);
    const stopped = await runEnded();
    expect(stopped.outcome).toBe('stopped');

    // The alert opens over the Log, on top of it, and closes by its own button.
    const alertOnTop = `(() => {
      const alert = [...document.querySelectorAll('dialog[open]')].find((d) =>
        d.textContent.includes('The AI model is not answering'));
      if (!alert) return null;
      const box = alert.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return alert.contains(hit);
    })()`;
    expect(
      await waitFor(
        () => page.evaluate<boolean | null>(alertOnTop),
        (v) => v !== null,
        20_000,
      ),
    ).toBe(true);
    expect(await page.evaluate<boolean>(logOpen)).toBe(true);
    await page.evaluate(
      `[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Close').click()`,
    );
    expect(await page.evaluate<boolean | null>(alertOnTop)).toBeNull();
  }, 240_000);
});

describe('the Settings connection test', () => {
  it('answers from the model in the field in one small call, and marks nothing down', async () => {
    const model = await startFakeModel();
    undo.push(() => model.close());
    api = await startApi(runBrowser, modelEnv(model));
    undo.push(() => api.stop());
    const dashboard = await startDashboard(api.url);
    undo.push(() => dashboard.close());
    const page = await openPage(viewer.profileDir, `${dashboard.url}/settings`);
    undo.push(() => page.close());

    const button = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Test connection')`;
    const ready = `Boolean(${button}) && !${button}.disabled`;
    const outcome = (pattern: RegExp) =>
      waitFor(
        () =>
          page.evaluate<string | null>(
            `[...document.querySelectorAll('span')].map((s) => s.textContent).find((t) => ${pattern}.test(t)) ?? null`,
          ),
        (text) => text !== null,
        20_000,
      );

    await waitFor(() => page.evaluate<boolean>(ready), Boolean, 30_000);
    await page.evaluate(`${button}.click()`);
    expect(await outcome(/^Answered in/)).toMatch(/^Answered in \d+\.\d s\.$/);
    expect(model.calls).toHaveLength(1);

    model.setUnknown(true);
    await waitFor(() => page.evaluate<boolean>(ready), Boolean, 10_000);
    await page.evaluate(`${button}.click()`);
    expect(await outcome(/not a valid model ID/)).toMatch(/^400: /);
    expect(model.calls).toHaveLength(2);
    // A press is not a classification: the model is not marked down for it.
    expect((await api.json<Health>('/api/health')).modelOutage).toBeNull();
  }, 120_000);
});

describe('a model that is down', () => {
  it('stops the run, holds the queue, alerts the dashboard, and goes on at the next Run', async () => {
    resetPitfalls();
    const model = await startFakeModel();
    undo.push(() => model.close());
    model.setDown(true);

    const sitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-e2e-sites-'));
    undo.push(() => fs.rmSync(sitesDir, { recursive: true, force: true }));
    const sitesFile = path.join(sitesDir, 'sites.json');
    // Its walled posting waits for a person until BOT_MANUAL_TIMEOUT_MS, which keeps
    // the run in flight for as long as the model takes to count as down.
    fs.writeFileSync(sitesFile, JSON.stringify([`${server.url}/pitfalls/challenge/jobs`]));

    api = await startApi(runBrowser, {
      ...modelEnv(model),
      SITES_FILE: sitesFile,
      BOT_MANUAL_TIMEOUT_MS: '240000',
    });
    undo.push(() => api.stop());
    // A run in flight at the end would outlive the API it reports to.
    undo.push(async () => {
      await fetch(`${api.url}/api/fetch/run`, { method: 'DELETE' });
      await runEnded();
    });

    const dashboard = await startDashboard(api.url);
    undo.push(() => dashboard.close());
    const page = await openPage(viewer.profileDir, dashboard.url);
    undo.push(() => page.close());

    // Run, as the dashboard's button asks for it.
    const started = await fetch(`${api.url}/api/fetch/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });
    expect(started.status).toBe(202);
    // The run has listed its board, claiming each posting on it, before the model counts as down.
    await waitFor(
      async () => fetchLog(api.dataDir),
      (log) => log.some((l) => l.event === 'scraperLinks' && /→ [1-9]\d* unseen/.test(l.msg ?? '')),
      60_000,
    );
    for (const n of [1, 2, 3]) await submitPosting(n);

    const { modelOutage } = await waitFor(
      () => api.json<Health>('/api/health'),
      (health) => health.modelOutage !== null,
      180_000,
    );
    expect(modelOutage).toMatchObject({ jobs: 2, lastError: expect.stringContaining('timed out') });

    const stopped = await runEnded();
    expect(stopped.outcome).toBe('stopped');
    expect(stopped.lines).toContain('[run] stopping: the AI model is not answering');
    // The model's failures are in the run's log beside the fetcher's output, where the Log reads.
    expect(stopped.lines).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^\[queue\] no answer from the model for https:\/\/example\.com\/jobs\/1 — trying again in 2 s \(try 1 of 3\): OpenRouter timed out/,
        ),
        expect.stringMatching(/^\[queue\] no answer from the model for the last 2 jobs/),
      ]),
    );

    // The API stopped the run, so it never reported its end: what it listed and never
    // submitted has to be free again, or the next Run skips it for six hours.
    const walled = `${server.url}/pitfalls/challenge/jobs/${WALLED_POSTING.id}`;
    const claim = await fetch(`${api.url}/api/links`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ urls: [walled] }),
    });
    expect(((await claim.json()) as { unseen: string[] }).unseen).toEqual([walled]);

    // Held rather than failed, and the model is not asked again while it is down.
    const held = await jobs();
    expect(held.filter((j) => j.status !== 'pending' && j.status !== 'processing')).toEqual([]);
    const asked = model.calls.length;
    await sleep(3_000);
    expect(model.calls).toHaveLength(asked);

    // The dashboard was open all along: the alert came over its event stream.
    const alert = await waitFor(
      () =>
        page.evaluate<string | null>(`document.querySelector('dialog[open]')?.textContent ?? null`),
      (text) => text !== null,
      20_000,
    );
    expect(alert).toContain('The AI model is not answering');
    expect(
      await page.evaluate<string | null>(
        `document.querySelector('dialog[open] a')?.getAttribute('href') ?? null`,
      ),
    ).toBe('/settings');

    // The model is back. The reader closes the alert and presses Run again.
    model.setDown(false);
    fs.writeFileSync(sitesFile, JSON.stringify([`${server.url}/generic/jobs`]));
    await page.evaluate(
      `[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Close').click()`,
    );
    const runButton = `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Run')`;
    await waitFor(() => page.evaluate<boolean>(`Boolean(${runButton})`), Boolean, 10_000);
    await page.evaluate(`${runButton}.click()`);

    await waitFor(
      () => api.json<Health>('/api/health'),
      (health) => health.modelOutage === null,
      60_000,
    );
    await waitFor(jobs, (all) => [1, 2, 3].every((n) => statusOf(all, n) === 'passed'), 90_000);
    expect((await runEnded()).outcome).toBe('finished');
  }, 420_000);
});
