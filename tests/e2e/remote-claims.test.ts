/**
 * A remote posting whose board can name one country only, while its text says the team
 * hires anywhere: the excluded place is held for the model, which reads the posting.
 * Served as an Ashby board, so the real handler parses the place and the work type.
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

// Filled in before the first test's API starts, since useSuite reads env then.
beforeAll(async () => {
  model = await startFakeModel(() => ({
    isJob: true,
    isRemote: true,
    hiringScope: 'worldwide',
    locations: [],
  }));
  Object.assign(env, modelEnv(model));
});

afterAll(() => model?.close());

describe('a remote posting in an excluded country', () => {
  it('goes to the model when its text claims no borders, and drops at the screen otherwise', async () => {
    const { jobs } = await runFetch(suite.api, [`${suite.server.url}/ashby/jobs`]);
    const find = (p: { title: string }) => jobs.find((j) => j.title === p.title);
    const asked = (p: { id: string }) => model.calls.some((url) => url?.includes(p.id));

    const anywhere = find(ASHBY_POSTINGS.remoteIndiaAnywhere);
    expect(anywhere?.status, JSON.stringify(anywhere)).toBe('passed');
    expect(asked(ASHBY_POSTINGS.remoteIndiaAnywhere)).toBe(true);

    const bound = find(ASHBY_POSTINGS.remoteIndia);
    expect(bound?.status, JSON.stringify(bound)).toBe('dropped');
    expect(bound?.reason).toBe('excluded-location');
    expect(asked(ASHBY_POSTINGS.remoteIndia)).toBe(false);
  });
});
