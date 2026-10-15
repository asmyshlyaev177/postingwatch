/**
 * A posting's apply form, read from each vendor where it serves it, reaches the model ahead
 * of the posting and stays with the job for the dashboard. Every vendor is served on a host
 * naming it, so the real handler reads the posting and the real request reads the form.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { JobDetail } from '@postingwatch/api/contract';
import { modelEnv, runFetch, startFakeModel, useSuite } from './harness.js';
import type { FakeModel, FetchOutcome } from './harness.js';
import {
  CLOSED_FORM,
  FORM_POSTINGS,
  formRequests,
  resetApplyFormScenario,
} from './scenarios/apply-forms.js';
import type { FormPosting } from './scenarios/apply-forms.js';

const env: Record<string, string> = {};
const suite = useSuite(resetApplyFormScenario, env);
let model: FakeModel;

// Filled in before the first test's API starts, since useSuite reads env then.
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

const HEADER = 'APPLY FORM QUESTIONS';

/** The prompt the model got for a posting, and the job the API holds for it. */
async function readBack(outcome: FetchOutcome, p: FormPosting) {
  const job = outcome.jobs.find((j) => j.title === p.title);
  const prompt = model.prompts.find((text) => text.includes(`${p.host}:`) && text.includes(p.path));
  const detail = job ? await suite.api.json<JobDetail>(`/api/jobs/${job.id}`) : undefined;
  return { job, prompt, facts: detail?.facts };
}

describe('the apply form of every vendor it is read from', () => {
  it("reaches the model ahead of the posting as the employer's own questions, and is kept", async () => {
    const outcome = await runFetch(suite.api, [`${suite.server.url}/apply-forms/jobs`]);

    for (const p of Object.values(FORM_POSTINGS)) {
      const { job, prompt, facts } = await readBack(outcome, p);
      const name = `${p.vendor} on ${p.host}`;
      // Read and classified at all, or nothing below says anything about the form.
      expect(job?.status, `${name}: ${JSON.stringify(job)}`).toBe('passed');
      expect.soft(facts?.applyQuestions, name).toEqual(p.questions);

      expect.soft(prompt, name).toContain(HEADER);
      const formEnd = prompt?.indexOf('\n\nPOSTING:\n') ?? -1;
      expect.soft(prompt?.indexOf(HEADER), name).toBeLessThan(formEnd);
      const form = prompt?.slice(0, formEnd) ?? '';
      for (const q of p.questions) expect.soft(form, name).toContain(q.label);
      // The vendor's own fields and uploads, which every form here mixes in.
      for (const own of [
        'First name',
        'First Name',
        'Email',
        'Resume',
        'Portfolio',
        'Cover letter',
      ]) {
        expect.soft(form, name).not.toContain(own);
      }
      // The run's log is what a form read is debugged from.
      const isRead = (m: string) =>
        m.includes(`${p.vendor} apply form of http://${p.host}:`) &&
        m.includes(`${p.path}: ${p.questions.length} questions`);
      expect.soft(outcome.messages.some(isRead), name).toBe(true);
    }
    // Asked on the hosts the vendors serve them on, which the fixture answers as `.localhost`.
    expect(formRequests.sort()).toEqual(
      [
        'boards-api.greenhouse.io.localhost GET /v1/boards/fernbank/jobs/4711001',
        'jobs.ashbyhq.com.localhost POST /api/non-user-graphql',
        'fernbank.recruitee.com.localhost GET /api/offers/react-engineer-2026',
        `jobs.lever.co.localhost GET ${FORM_POSTINGS.lever.path}/apply`,
        'jobs.workable.com.localhost GET /api/v1/jobs/fRnB4nk7Vw/form',
        'apply.workable.com.localhost GET /api/v1/jobs/5C0DE1A2B3/form',
        `jobs.jobvite.com.localhost GET ${FORM_POSTINGS.jobvite.path}/apply`,
      ].sort(),
    );
  });

  it('classifies a posting on its text when the vendor no longer serves its form', async () => {
    const outcome = await runFetch(suite.api, [`${suite.server.url}/apply-forms/closed`]);
    const { job, prompt, facts } = await readBack(outcome, CLOSED_FORM);

    expect(formRequests).toEqual([`jobs.lever.co.localhost GET ${CLOSED_FORM.path}/apply`]);

    expect(job?.status, JSON.stringify(job)).toBe('passed');
    expect(facts?.applyQuestions).toBeUndefined();
    expect(prompt).toBeDefined();
    expect(prompt).not.toContain(HEADER);
    expect(
      outcome.messages.some((m) =>
        new RegExp(`lever apply form of .*${CLOSED_FORM.path}.*answered 404`).test(m),
      ),
    ).toBe(true);
  });
});
