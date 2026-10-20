/**
 * A posting a free check drops still leaves its fingerprint, so a copy of it from a board that
 * states less is judged as that listing, while a copy stating another place or arrangement is
 * judged on its own and can still be sent. Copies kept apart name each other as siblings.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { JobFacts } from '@postingwatch/core/types';
import type { JobDetail, JobEvent, JobsPage } from '@postingwatch/api/contract';
import { modelEnv, runFetch, startFakeModel, useSuite, waitFor } from './harness.js';
import type { Api, FakeModel } from './harness.js';
import { COPIED_POSTING } from './scenarios/copies.js';
import { description } from './scenarios/html.js';

const env: Record<string, string> = {
  WORK_TYPES: 'remote,hybrid,on-site',
  ALLOWED_LOCATIONS: 'tbilisi,georgia',
};
const suite = useSuite(() => {}, env);
let model: FakeModel;

// What the model answered on 2026-10-05, reading a description that names no place.
beforeAll(async () => {
  model = await startFakeModel(() => ({
    isJob: true,
    area: 'frontend',
    isRemote: true,
    hiringScope: 'unspecified',
    locations: [],
  }));
  Object.assign(env, modelEnv(model));
});

afterAll(() => model?.close());

/** The posting as the extension sends it: LinkedIn's signed-in view states the arrangement. */
const fromExtension = (
  jobId: string,
  facts: Pick<JobFacts, 'workTypes' | 'location'>,
): JobFacts => {
  const p = COPIED_POSTING;
  return {
    url: `https://www.linkedin.com/jobs/view/${jobId}/`,
    site: 'www.linkedin.com',
    title: p.title,
    company: p.company,
    description: description(p),
    text: `${p.title}\n${p.company}\n${description(p)}`,
    ...facts,
  };
};

/** The jobs a job page links as its siblings, by id. */
async function siblingsOf(api: Api, id: number | undefined): Promise<number[]> {
  const job = await api.json<JobDetail>(`/api/jobs/${id}`);
  const sibling = job.ghost?.signals.find((signal) => signal.id === 'sibling');
  return (sibling?.jobs ?? []).map((j) => j.id).sort((a, b) => a - b);
}

/** The job events the dashboards get, kept from the moment the stream opens. */
async function listen(api: Api): Promise<{ events: JobEvent[]; close: () => void }> {
  const socket = new WebSocket(`${api.url.replace(/^http/, 'ws')}/api/events`);
  const events: JobEvent[] = [];
  socket.addEventListener('message', (e) => events.push(JSON.parse(String(e.data)) as JobEvent));
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  return { events, close: () => socket.close() };
}

const onSiteInDubai = {
  workTypes: ['on-site'],
  location: 'Dubai, Dubai, United Arab Emirates',
} satisfies Pick<JobFacts, 'workTypes' | 'location'>;

const fetchBoardCopy = async (api: Api, serverUrl: string) => {
  const { jobs } = await runFetch(api, [`${serverUrl}/copies/jobs`]);
  const board = jobs.find((j) => j.url.includes(`/copies/jobs/${COPIED_POSTING.id}`));
  expect(board, JSON.stringify(jobs)).toBeDefined();
  return board;
};

async function submitAndSettle(api: Api, facts: JobFacts) {
  const res = await fetch(`${api.url}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(facts),
  });
  expect(res.ok, await res.clone().text()).toBe(true);
  const page = await waitFor(
    () => api.json<JobsPage>('/api/jobs?limit=200&days=0'),
    (p) =>
      p.items.some(
        (j) => j.url === facts.url && j.status !== 'pending' && j.status !== 'processing',
      ),
  );
  return page.items.find((j) => j.url === facts.url);
}

describe('one posting from the extension and from a board that states less', () => {
  it('drops the board copy as its twin was dropped, and still sends a remote copy', async () => {
    const asked = model.calls.length;
    const onSite = await submitAndSettle(suite.api, fromExtension('36001', onSiteInDubai));
    expect(onSite?.status, JSON.stringify(onSite)).toBe('dropped');
    expect(onSite?.reason).toBe('not-allowed-location');

    const board = await fetchBoardCopy(suite.api, suite.server.url);
    expect(board?.status, JSON.stringify(board)).toBe('dropped');
    expect(board?.reason).toBe('not-allowed-location');
    // Every copy shares the title, and the remote one below is the first sent to the model.
    expect(model.calls.slice(asked)).not.toContain(COPIED_POSTING.title);

    const remote = await submitAndSettle(
      suite.api,
      fromExtension('36002', { workTypes: ['remote'], location: 'United Arab Emirates' }),
    );
    expect(remote?.status, JSON.stringify(remote)).toBe('passed');
    expect(model.calls.slice(asked)).toContain(COPIED_POSTING.title);

    expect(await siblingsOf(suite.api, board?.id)).toEqual([onSite?.id, remote?.id]);
    expect(await siblingsOf(suite.api, remote?.id)).toEqual([onSite?.id, board?.id]);
  });

  // The other order: the fetcher read the board copy first, and with no work type stated it was
  // sent. The extension's copy, on site in Dubai, comes after: dropped, with the sent one kept.
  it('keeps the board copy sent before the on-site copy came, and links the two', async () => {
    const board = await fetchBoardCopy(suite.api, suite.server.url);
    expect(board?.status, JSON.stringify(board)).toBe('passed');

    const stream = await listen(suite.api);
    const onSite = await submitAndSettle(suite.api, fromExtension('36001', onSiteInDubai));
    expect(onSite?.status, JSON.stringify(onSite)).toBe('dropped');
    expect(onSite?.reason).toBe('not-allowed-location');
    // The sent job names its new sibling too, and an open dashboard hears its row change.
    await waitFor(
      async () => stream.events,
      (events) =>
        events.some(
          (e) =>
            e.type === 'upsert' &&
            e.job.id === board?.id &&
            e.job.ghost?.signals.some((signal) => signal.id === 'sibling') === true,
        ),
      10_000,
    );
    stream.close();

    const sent = await suite.api.json<JobDetail>(`/api/jobs/${board?.id}`);
    expect(sent.status).toBe('passed');
    expect(await siblingsOf(suite.api, board?.id)).toEqual([onSite?.id]);
    expect(await siblingsOf(suite.api, onSite?.id)).toEqual([board?.id]);
  });
});
