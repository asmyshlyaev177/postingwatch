/**
 * The dashboard's Check New on a LinkedIn posting a guest fetch passed, in a real run: the guest
 * page shows no arrangement, so the signed-in read's work type is the first stated, and an
 * on-site one drops the job and closes the tab.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { JobFacts } from '@postingwatch/core/types';
import type { JobDetail, SubmitResult } from '@postingwatch/api/contract';
import { modelEnv, runFetch, startFakeModel, useSuite } from './harness.js';
import type { FakeModel } from './harness.js';
import { description } from './scenarios/html.js';
import {
  SIMILAR_JOB_TITLE,
  SIMILAR_REMOTE_LOCATION,
  SIMILAR_REMOTE_POSTING,
  linkedinSimilarSearchUrl,
  postingUrl,
  resetLinkedin,
} from './scenarios/linkedin.js';

const env: Record<string, string> = {};
const suite = useSuite(resetLinkedin, env);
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

describe('Check New on a posting the guest fetch passed', () => {
  // Job 4493291685 (2026-11-22): the guest page's "similar jobs" listed "REMOTE - Engineer II",
  // the fetcher stored remote off it, and the check tab's On-site read could no longer drop it.
  it('drops it once the signed-in read states on-site', async () => {
    const p = SIMILAR_REMOTE_POSTING;
    const url = postingUrl(port(), p);
    // The precondition: the similar job's title sits below the description, and nothing above it says remote.
    const html = await (await fetch(url)).text();
    const descriptionAt = html.indexOf('description__text');
    expect(descriptionAt).toBeGreaterThan(0);
    expect(html.indexOf(SIMILAR_JOB_TITLE)).toBeGreaterThan(descriptionAt);
    expect(html.slice(0, descriptionAt).toLowerCase()).not.toContain('remote');

    const outcome = await runFetch(suite.api, [linkedinSimilarSearchUrl(port())]);
    const job = outcome.jobs.find((j) => j.url === url);
    expect(job?.status, outcome.output).toBe('passed');

    // The check tab's read, as the extension sends it: the signed-in page shows the On-site badge.
    const facts: JobFacts = {
      url,
      site: 'www.linkedin.com',
      title: p.title,
      company: p.company,
      location: SIMILAR_REMOTE_LOCATION,
      workTypes: ['on-site'],
      description: description(p),
      text: `${p.title}\n${p.company}\n${SIMILAR_REMOTE_LOCATION}\n${description(p)}`,
    };
    const res = await fetch(`${suite.api.url}/api/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(facts),
    });
    const reply = (await res.json()) as SubmitResult;
    expect(reply).toMatchObject({ status: 'known', id: job!.id, jobStatus: 'dropped' });
    expect((await suite.api.json<JobDetail>(`/api/jobs/${job!.id}`)).status).toBe('dropped');
  });
});
