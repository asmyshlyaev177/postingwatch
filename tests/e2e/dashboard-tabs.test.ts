/**
 * The dashboard open in many tabs at once, the way a reader opens job pages down the list:
 * a real API, the dashboard from source and background tabs in a real browser. `pnpm test:e2e`.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { SubmitResult } from '@postingwatch/api/contract';
import { description } from './scenarios/html.js';
import { openPage, startApi, startDashboard, startSuiteBrowser, waitFor } from './harness.js';
import type { Api, Dashboard, Page, SuiteBrowser } from './harness.js';

// The browser keeps six HTTP/1.1 connections per origin for all its tabs together. Each tab
// held two SSE streams, so the list and two job tabs took all six (2026-10-02).
const JOB_TABS = 8;

let browser: SuiteBrowser;
let api: Api;
let dashboard: Dashboard;
const pages: Page[] = [];

beforeAll(async () => {
  browser = await startSuiteBrowser();
  api = await startApi(browser);
  dashboard = await startDashboard(api.url);
});

afterAll(async () => {
  await Promise.all(pages.map((page) => page.close()));
  await dashboard?.close();
  api?.stop();
  await browser?.stop();
});

const titleOf = (n: number) => `Tabs developer ${n}`;

async function submitPosting(n: number): Promise<number> {
  const posting = { id: `tabs-${n}`, title: titleOf(n), company: 'Tabs Co' };
  const res = await fetch(`${api.url}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      url: `https://example.com/tabs/${n}`,
      site: 'example',
      title: posting.title,
      text: description(posting),
    }),
  });
  const { id } = (await res.json()) as SubmitResult;
  if (id === null) throw new Error(`posting ${n} was not queued`);
  return id;
}

async function open(url: string): Promise<Page> {
  const page = await openPage(browser.profileDir, url);
  pages.push(page);
  return page;
}

// The job page's own heading, after the list's in the document: the list stays mounted under it.
const heading = `[...document.querySelectorAll('h1')].at(-1)?.textContent ?? null`;

describe('the dashboard in many tabs', () => {
  it('loads every job page opened in a background tab, and the list stays live', async () => {
    const list = await open(`${dashboard.url}/?filter=%27all%27`);
    const hasRunButton = `[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Run')`;
    await waitFor(() => list.evaluate<boolean>(hasRunButton), Boolean, 30_000);
    const ids: number[] = [];
    for (let n = 0; n < JOB_TABS; n++) ids.push(await submitPosting(n));
    const tabs = [];
    for (const id of ids) tabs.push(await open(`${dashboard.url}/jobs/${id}`));

    const deadline = Date.now() + 45_000;
    const headings = await Promise.all(
      tabs.map((tab, n) =>
        waitFor(
          () => tab.evaluate<string | null>(heading),
          (text) => text === titleOf(n),
          Math.max(0, deadline - Date.now()),
        ).catch(() => tab.evaluate<string | null>(heading)),
      ),
    );
    expect(headings).toEqual(ids.map((_, n) => titleOf(n)));

    // A job submitted now reaches the list through its stream...
    const late = titleOf(JOB_TABS);
    await submitPosting(JOB_TABS);
    const seen = await waitFor(
      () => list.evaluate<boolean>(`document.body.innerText.includes(${JSON.stringify(late)})`),
      Boolean,
      15_000,
    ).catch(() => false);
    expect(seen).toBe(true);

    // ...and a fresh request from it still finds a connection to go out on.
    await list.evaluate(`fetch('/api/health').then((r) => { window.healthStatus = r.status; }); 0`);
    const status = await waitFor(
      () => list.evaluate<number | null>('window.healthStatus ?? null'),
      (s) => s === 200,
      5_000,
    ).catch(() => null);
    expect(status).toBe(200);
  });
});
