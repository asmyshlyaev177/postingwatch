/**
 * A careers page no board handler knows, as cplusoft.com's was on 2026-10-24: its JSON-LD holds
 * one paragraph and an email for the company, while "Full Time (On Site)" and the city are only on
 * the page. The gates read the page text, and EXTRACT_MODEL names the job.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { JobDetail } from '@postingwatch/api/contract';
import { modelEnv, runFetch, startApi, startFakeModel, useSuite } from './harness.js';
import type { Api, FakeModel } from './harness.js';
import {
  CAREERS_BANNER,
  CAREERS_HOST,
  CAREERS_JSON_LD_COMPANY,
  CAREERS_POSTING,
} from './scenarios/careers-site.js';

const NAMES_MODEL = 'stand-in/extract';
const env: Record<string, string> = { WORK_TYPES: 'remote,hybrid,on-site' };
const suite = useSuite(() => {}, env);
let model: FakeModel;

// A names answer that also carries a work type and a place, which must never reach the gates.
const NAMES = {
  title: CAREERS_POSTING.title,
  company: CAREERS_POSTING.company,
  workType: 'remote',
  location: 'Anywhere',
};
let namesAnswer: Record<string, unknown> = NAMES;

// What the merged prompt answers on the posting block: an on-site role in Qatar.
const MERGED = {
  isJob: true,
  isRemote: false,
  hiringScope: 'limited',
  locations: ['Qatar'],
  area: 'fullstack',
};

beforeAll(async () => {
  model = await startFakeModel((_posting, name) => (name === NAMES_MODEL ? namesAnswer : MERGED));
  Object.assign(env, modelEnv(model), { EXTRACT_MODEL: NAMES_MODEL });
});

afterAll(() => model?.close());

const careersUrl = () => `http://${CAREERS_HOST}:${new URL(suite.server.url).port}/careers`;
const mainModel = () => modelEnv(model).OPENROUTER_PAID_MODEL;
const promptsTo = (name: string) => model.prompts.filter((_, i) => model.models[i] === name);

async function fetchCareers(api: Api) {
  model.prompts.length = 0;
  model.models.length = 0;
  const { jobs } = await runFetch(api, [careersUrl()]);
  const job = jobs.find((j) => j.url.includes(CAREERS_POSTING.id));
  expect(job, JSON.stringify(jobs)).toBeDefined();
  return job!;
}

async function withApi<T>(extraEnv: Record<string, string>, fn: (api: Api) => Promise<T>) {
  const api = await startApi(suite.browser, { ...env, ...extraEnv });
  try {
    return await fn(api);
  } finally {
    await api.stop();
  }
}

describe('a careers page with no board handler', () => {
  it('reads the page text under the names EXTRACT_MODEL gives', async () => {
    const job = await fetchCareers(suite.api);
    const shown = JSON.stringify(job);
    // The JSON-LD paragraph is read as the description and says nothing of the arrangement.
    const { facts } = await suite.api.json<JobDetail>(`/api/jobs/${job.id}`);
    expect(facts.description, shown).toContain('About the Role');
    expect(facts.description, shown).not.toContain('On Site');

    expect(promptsTo(NAMES_MODEL), shown).toHaveLength(1);
    const [merged] = promptsTo(mainModel());
    expect(merged, shown).toContain('Full Time (On Site)');
    expect(merged).toContain(`Title: ${CAREERS_POSTING.title}`);
    expect(merged).toContain(`Company: ${CAREERS_POSTING.company}`);
    // The names model's work type and place never reach the gates.
    expect(merged).not.toContain('Work type: remote');
    expect(merged).not.toContain('Anywhere');

    expect(job, shown).toMatchObject({
      title: CAREERS_POSTING.title,
      company: CAREERS_POSTING.company,
      status: 'dropped',
      reason: 'isRemote=false',
    });
  });

  it("keeps the page's own names when EXTRACT_MODEL is blank", async () => {
    const job = await withApi({ EXTRACT_MODEL: '' }, fetchCareers);
    const shown = JSON.stringify(job);
    expect(promptsTo(NAMES_MODEL), shown).toHaveLength(0);
    const [merged] = promptsTo(mainModel());
    expect(merged, shown).toContain('Full Time (On Site)');
    expect(merged).toContain(`Title: ${CAREERS_BANNER}`);
    expect(job, shown).toMatchObject({
      title: CAREERS_BANNER,
      company: CAREERS_JSON_LD_COMPANY,
      status: 'dropped',
      reason: 'isRemote=false',
    });
  });

  it("keeps the page's own names when EXTRACT_MODEL names nothing", async () => {
    namesAnswer = {};
    try {
      const job = await withApi({}, fetchCareers);
      const shown = JSON.stringify(job);
      expect(promptsTo(NAMES_MODEL), shown).toHaveLength(1);
      expect(job, shown).toMatchObject({
        title: CAREERS_BANNER,
        status: 'dropped',
        reason: 'isRemote=false',
      });
    } finally {
      namesAnswer = NAMES;
    }
  });
});
