import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// The names call as classify makes it: one chat completion to EXTRACT_MODEL on the main
// model's connection. fetch is stubbed and answers from `state`.
const state = vi.hoisted(() => ({
  status: 200,
  // A 200's body, or an error status's text.
  body: {} as unknown,
  // Hold the request until its deadline aborts it.
  isStalled: false,
  requests: [] as Array<Record<string, unknown>>,
}));

vi.mock('#src/config.js', () => ({
  config: {
    openrouter: {
      url: 'https://openrouter.ai/api',
      apiKey: 'sk-or-test',
      paidModel: 'vendor/main',
      extractModel: 'vendor/names',
    },
    llm: { maxPageChars: 1000, timeoutMs: 30_000 },
    mergedPrompt: 'Report all facts as JSON.',
    excludedLocations: [],
    locationLlmFallback: false,
  },
}));
vi.mock('#src/notifier.js', () => ({ notifyDesktop: vi.fn() }));
vi.mock('#src/debug.js', () => ({ log: vi.fn(), logEvent: vi.fn() }));

import { extractJobNames, parseJobNames, resetJobNamesForTests } from '#src/job-names.js';
import { askModelAnswer } from '#src/llm.js';
import * as fmt from '#src/log-formats.js';
import { getLastModelError, getModelOutage } from '#src/model-health.js';
import { notifyDesktop } from '#src/notifier.js';

const URL = 'https://careers.example.com/jobs/full-stack-3';
const chat = (content: string, usage?: { cost?: number }) => ({
  choices: [{ message: { content }, finish_reason: 'stop' }],
  ...(usage ? { usage } : {}),
});

const untilAborted = (signal?: AbortSignal): Promise<never> =>
  new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));

beforeEach(() => {
  resetJobNamesForTests();
  vi.clearAllMocks();
  Object.assign(state, { status: 200, body: chat('{}'), isStalled: false, requests: [] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string; signal?: AbortSignal }) => {
      state.requests.push(JSON.parse(init.body) as Record<string, unknown>);
      if (state.isStalled) return untilAborted(init.signal);
      return {
        ok: state.status === 200,
        status: state.status,
        text: async () => String(state.body),
        json: async () => state.body,
      };
    }),
  );
});

afterEach(() => vi.restoreAllMocks());

describe('parseJobNames', () => {
  it('reads and trims the two names', () => {
    const raw = JSON.stringify({ title: ' Full Stack Engineer ', company: 'Cplusoft' });
    expect(parseJobNames(raw)).toEqual({ title: 'Full Stack Engineer', company: 'Cplusoft' });
  });

  it('drops every key but the names', () => {
    const raw = JSON.stringify({
      title: 'Dev',
      company: 'Acme',
      workType: 'remote',
      location: 'Anywhere',
      postingText: 'Build things.',
    });
    expect(parseJobNames(raw)).toEqual({ title: 'Dev', company: 'Acme' });
  });

  it('reads the object after prose that holds braces of its own', () => {
    const raw =
      'The answer has the shape {title, company}. Answer: {"title":"Dev","company":"Acme"}';
    expect(parseJobNames(raw)).toEqual({ title: 'Dev', company: 'Acme' });
  });

  it('leaves out a null, blank or non-string name', () => {
    expect(parseJobNames(JSON.stringify({ title: 'Dev', company: null }))).toEqual({
      title: 'Dev',
      company: undefined,
    });
  });

  it.each([
    ['both names blank', JSON.stringify({ title: '', company: 7 })],
    ['names nothing', '{}'],
    ['an array', '[1, 2]'],
    ['no JSON at all', 'no answer'],
    ['an empty answer', ''],
  ])('is null on %s', (_name, raw) => {
    expect(parseJobNames(raw)).toBeNull();
  });
});

describe('extractJobNames', () => {
  it('asks EXTRACT_MODEL and returns the names with the logged cost', async () => {
    const logged = vi.spyOn(fmt.scraperJobNames, 'log');
    state.body = chat(JSON.stringify({ title: 'Dev', company: 'Acme' }), { cost: 0.0003 });
    expect(await extractJobNames(URL, 'Dev at Acme')).toEqual({ title: 'Dev', company: 'Acme' });
    expect(state.requests).toHaveLength(1);
    expect(state.requests[0]).toMatchObject({ model: 'vendor/names' });
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ url: URL, cost: 0.0003 }));
  });

  it.each([
    ['a 500', () => Object.assign(state, { status: 500, body: 'upstream error' })],
    ['an answer that names nothing', () => Object.assign(state, { body: chat('{}') })],
    [
      'a cut answer',
      () => Object.assign(state, { body: { choices: [{ finish_reason: 'length' }] } }),
    ],
  ])('is null on %s and leaves the main model healthy', async (_name, arrange) => {
    arrange();
    expect(await extractJobNames(URL, 'Dev at Acme')).toBeNull();
    expect(getModelOutage()).toBeNull();
    expect(getLastModelError()).toBeNull();
  });

  it('gives up at its own 15 s deadline, not LLM_TIMEOUT_MS', async () => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const deadlines: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      deadlines.push(ms);
      return realTimeout(10);
    });
    state.isStalled = true;
    expect(await extractJobNames(URL, 'Dev at Acme')).toBeNull();
    expect(deadlines).toEqual([15_000]);
    expect(getModelOutage()).toBeNull();
  });

  it('turns itself off after the provider refuses the model', async () => {
    Object.assign(state, {
      status: 400,
      body: '{"error":{"message":"x is not a valid model ID"}}',
    });
    expect(await extractJobNames(URL, 'Dev at Acme')).toBeNull();
    expect(getLastModelError()).toBeNull();
    Object.assign(state, { status: 200, body: chat('{"title":"Dev"}') });
    expect(await extractJobNames(URL, 'Dev at Acme')).toBeNull();
    expect(state.requests).toHaveLength(1);
  });

  it("raises no credit alert on its own 402: the main model's queue does not wait on it", async () => {
    Object.assign(state, { status: 402, body: '{"error":{"message":"Insufficient credits"}}' });
    expect(await extractJobNames(URL, 'Dev at Acme')).toBeNull();
    expect(notifyDesktop).not.toHaveBeenCalled();
  });
});

describe('askModelAnswer', () => {
  it.each([
    ['the charge the provider sends', { cost: 0.0003 }, 0.0003],
    ['0 when it sends none', undefined, 0],
  ])('reports %s', async (_name, usage, cost) => {
    state.body = chat('{"isJob":true}', usage);
    expect(await askModelAnswer('system', 'user')).toEqual({ content: '{"isJob":true}', cost });
  });
});
