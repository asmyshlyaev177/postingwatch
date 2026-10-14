/**
 * The second look at notified LinkedIn postings, in a real run: the fetcher reads each again
 * in the browser and records whether applications have closed.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { JobFacts } from '@postingwatch/core/types';
import type { JobDetail, JobsPage } from '@postingwatch/api/contract';
import { modelEnv, runFetch, startFakeModel, useSuite, waitFor } from './harness.js';
import type { Api, FakeModel } from './harness.js';
import { description } from './scenarios/html.js';
import type { Posting } from './scenarios/html.js';
import { RECHECK_POSTINGS, recheckUrl } from './scenarios/linkedin.js';

const HOUR_MS = 3_600_000;
const env: Record<string, string> = {};
const suite = useSuite(() => {}, env);
let model: FakeModel;

beforeAll(async () => {
  model = await startFakeModel(() => ({
    isJob: true,
    area: 'frontend',
    isRemote: true,
    hiringScope: 'worldwide',
    locations: [],
  }));
  Object.assign(env, modelEnv(model));
});

afterAll(() => model?.close());

const port = () => new URL(suite.server.url).port;

/** Sent by the extension three hours ago, as a notified LinkedIn posting is when a run looks again. */
async function notifiedThreeHoursAgo(api: Api, postings: Posting[]): Promise<void> {
  const postedAt = Date.now() - 3 * HOUR_MS;
  for (const p of postings) {
    const facts: JobFacts = {
      url: recheckUrl(port(), p),
      site: 'www.linkedin.com',
      title: p.title,
      company: p.company,
      description: description(p),
      text: `${p.title}\n${p.company}\n${description(p)}`,
      workTypes: ['remote'],
      location: 'Worldwide',
      posted: new Date(postedAt).toISOString(),
    };
    const res = await fetch(`${api.url}/api/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(facts),
    });
    expect(res.ok, await res.clone().text()).toBe(true);
  }
  const urls = postings.map((p) => recheckUrl(port(), p));
  const page = await waitFor(
    () => api.json<JobsPage>('/api/jobs?limit=200&days=0'),
    (pg) => urls.every((u) => pg.items.some((j) => j.url === u && j.status === 'passed')),
  );
  expect(page.items.filter((j) => urls.includes(j.url)).map((j) => j.status)).toEqual(
    postings.map(() => 'passed'),
  );
  // A look waits two hours after a posting reaches the store; the clock cannot be moved, the row can.
  const db = new Database(path.join(api.dataDir, 'postingwatch.db'));
  try {
    const backdate = db.prepare('UPDATE jobs SET created_at = ? WHERE url = ?');
    urls.forEach((u, i) => backdate.run(postedAt + i, u));
  } finally {
    db.close();
  }
}

const candidates = (api: Api) =>
  api.json<Array<{ id: number; url: string }>>('/api/rechecks?site=www.linkedin.com');

const jobAt = async (api: Api, url: string): Promise<JobDetail> => {
  const page = await api.json<JobsPage>('/api/jobs?limit=200&days=0');
  const id = page.items.find((j) => j.url === url)?.id;
  return api.json<JobDetail>(`/api/jobs/${id}`);
};

const isClosed = (job: JobDetail) => job.ghost?.signals.some((s) => s.id === 'closed') ?? false;

describe('the second look at notified LinkedIn postings', () => {
  // Plain HTTP met the guest wall on nearly every run of 2026-10-13/14. The closed notice
  // here is written by script, so only a browser read can find it.
  it('reads them in the browser and records which closed', async () => {
    const { open, closed } = RECHECK_POSTINGS;
    await notifiedThreeHoursAgo(suite.api, [open, closed]);
    // The precondition: both are due a second look.
    expect((await candidates(suite.api)).map((c) => c.url)).toEqual([
      recheckUrl(port(), open),
      recheckUrl(port(), closed),
    ]);

    const outcome = await runFetch(suite.api, [`${suite.server.url}/generic/jobs`]);

    expect(outcome.messages).toContain('[recheck] looked at 2 of 2 posting(s) again: 1 closed');
    expect(isClosed(await jobAt(suite.api, recheckUrl(port(), closed)))).toBe(true);
    expect(isClosed(await jobAt(suite.api, recheckUrl(port(), open)))).toBe(false);
    // Both were looked at, so neither is due again today.
    expect(await candidates(suite.api)).toEqual([]);
  });

  // A wall is one rate-limited page that clears on the next request (2026-10-14).
  it('skips a walled posting, reads on, and leaves the walled one for the next run', async () => {
    const { bounced, open } = RECHECK_POSTINGS;
    await notifiedThreeHoursAgo(suite.api, [bounced, open]);

    const outcome = await runFetch(suite.api, [`${suite.server.url}/generic/jobs`]);

    expect(outcome.messages).toContain(
      `[recheck] ${recheckUrl(port(), bounced)} walled: leaving it for the next run`,
    );
    expect(outcome.messages).toContain('[recheck] looked at 1 of 2 posting(s) again: 0 closed');
    expect((await candidates(suite.api)).map((c) => c.url)).toEqual([recheckUrl(port(), bounced)]);
  });

  it('stops after three walls in a row and leaves the rest for the next run', async () => {
    const { bounced, bounced2, bounced3, open } = RECHECK_POSTINGS;
    const walledFirst = [bounced, bounced2, bounced3, open];
    await notifiedThreeHoursAgo(suite.api, walledFirst);

    const outcome = await runFetch(suite.api, [`${suite.server.url}/generic/jobs`]);

    expect(outcome.messages).toContain(
      `[recheck] ${recheckUrl(port(), bounced3)} walled, 3 in a row: leaving the rest for the next run`,
    );
    expect(outcome.messages).toContain('[recheck] looked at 0 of 4 posting(s) again: 0 closed');
    expect((await candidates(suite.api)).map((c) => c.url)).toEqual(
      walledFirst.map((p) => recheckUrl(port(), p)),
    );
  });
});
