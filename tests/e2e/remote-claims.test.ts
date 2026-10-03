/**
 * EXCLUDED_LOCATIONS drops a remote posting placed there whatever its text says, while one
 * placed in a country neither allowed nor excluded goes to the model, which reads where it
 * hires. Served as an Ashby board, so the real handler parses the place and the work type.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { modelEnv, runFetch, startFakeModel, useSuite } from './harness.js';
import type { FakeModel } from './harness.js';
import { ASHBY_POSTINGS } from './scenarios/ashby.js';

const env: Record<string, string> = {
  WORK_TYPES: 'remote,hybrid,on-site',
  ALLOWED_LOCATIONS: 'tbilisi,georgia',
  EXCLUDED_LOCATIONS: 'india',
  // Unset, the remote gate answers for the model without asking it.
  IS_REMOTE_PROMPT: 'Is the job remote, and where may the applicant live?',
};
const suite = useSuite(() => {}, env);
let model: FakeModel;

// What the model reads in each posting; the classifier's own scoring does the rest.
const WORLDWIDE = { hiringScope: 'worldwide', locations: [] };
const SCOPES: Array<[{ id: string }, Record<string, unknown>]> = [
  [ASHBY_POSTINGS.remoteCanada, { hiringScope: 'limited', locations: ['Canada'] }],
];

// Filled in before the first test's API starts, since useSuite reads env then.
beforeAll(async () => {
  model = await startFakeModel((posting) => ({
    isJob: true,
    isRemote: true,
    ...(SCOPES.find(([p]) => posting?.includes(p.id))?.[1] ?? WORLDWIDE),
  }));
  Object.assign(env, modelEnv(model));
});

afterAll(() => model?.close());

describe('a remote posting whose board names one country', () => {
  it('drops in an excluded country before the model, and is the model\'s anywhere else', async () => {
    const { jobs } = await runFetch(suite.api, [`${suite.server.url}/ashby/jobs`]);
    const find = (p: { title: string }) => jobs.find((j) => j.title === p.title);
    const asked = (p: { id: string }) => model.calls.some((url) => url?.includes(p.id));
    const { remoteIndiaAnywhere, remoteCanadaAnywhere, remoteCanada } = ASHBY_POSTINGS;

    const india = find(remoteIndiaAnywhere);
    expect(india?.status, JSON.stringify(india)).toBe('dropped');
    expect(india?.reason).toBe('excluded-location');
    expect(asked(remoteIndiaAnywhere)).toBe(false);

    const anywhere = find(remoteCanadaAnywhere);
    expect(anywhere?.status, JSON.stringify(anywhere)).toBe('passed');
    const canada = find(remoteCanada);
    expect(canada?.status, JSON.stringify(canada)).toBe('geo');
    for (const p of [remoteCanadaAnywhere, remoteCanada]) expect(asked(p), p.title).toBe(true);
  });
});
