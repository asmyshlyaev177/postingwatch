import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#src/debug.js', () => ({ log: vi.fn(), logEvent: vi.fn() }));

import { config } from '#src/config.js';
import { log } from '#src/debug.js';
import {
  PRESCREEN_FIELDS,
  askPrescreen,
  buildPrescreenQuestions,
  prescreenJob,
  prescreenVerdict,
  resetPrescreenForTests,
  type PrescreenAnswers,
  type PrescreenGates,
} from '#src/prescreen.js';
import { DEFAULT_PRESCREEN_QUESTIONS, renderPrescreenPrompt } from '#src/prescreen-prompt.js';

const BASE_URL = 'https://openrouter.ai/api';
const DECISIONS_URL = `${BASE_URL}/alpha/decisions`;
const ALL_GATES: PrescreenGates = {
  isRemote: true,
  requiresOtherLanguage: true,
  belowMinSalary: true,
};
// Every field on the keep side of its threshold.
const KEEP: PrescreenAnswers = {
  isJob: 0.9,
  isRemote: 0.9,
  requiresGovEligibility: 0.1,
  requiresOtherLanguage: 0.1,
  belowMinSalary: 0.1,
};

const snapshot = {
  openrouter: { ...config.openrouter },
  mergedPrompt: config.mergedPrompt,
  prescreenPrompt: config.prescreenPrompt,
  allowedLanguages: config.allowedLanguages,
  minMonthlySalaryUsd: config.minMonthlySalaryUsd,
  maxPageChars: config.llm.maxPageChars,
};

interface Call {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}
let calls: Call[] = [];

/** fetch answering `respond()` for every request, recording what was sent. */
function stubFetch(respond: (signal?: AbortSignal) => unknown): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (
        url: string,
        init: { body: string; headers: Record<string, string>; signal?: AbortSignal },
      ) => {
        calls.push({
          url: String(url),
          body: JSON.parse(init.body) as Record<string, unknown>,
          headers: init.headers,
        });
        return respond(init.signal);
      },
    ),
  );
}

const okResponse = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
  json: async () => body,
});

const answersBody = (answers: Record<string, number>, cost = 0.0001) => ({
  answers: Object.fromEntries(Object.entries(answers).map(([k, p]) => [k, { noul: p }])),
  usage: { input_tokens: 900, output_tokens: 5, cost },
});

beforeEach(() => {
  resetPrescreenForTests();
  vi.clearAllMocks();
  calls = [];
  Object.assign(config.openrouter, {
    url: BASE_URL,
    apiKey: 'sk-or-test',
    prescreenModel: 'typesafe/jev-1.14',
  });
  Object.assign(config, {
    mergedPrompt: 'FACT 1. Report JSON.',
    allowedLanguages: ['English', 'Russian'],
    minMonthlySalaryUsd: 5000,
  });
  config.llm.maxPageChars = 1000;
  stubFetch(() => okResponse(answersBody(KEEP)));
});

afterEach(() => {
  Object.assign(config.openrouter, snapshot.openrouter);
  Object.assign(config, {
    mergedPrompt: snapshot.mergedPrompt,
    prescreenPrompt: snapshot.prescreenPrompt,
    allowedLanguages: snapshot.allowedLanguages,
    minMonthlySalaryUsd: snapshot.minMonthlySalaryUsd,
  });
  config.llm.maxPageChars = snapshot.maxPageChars;
  vi.unstubAllGlobals();
});

describe('prescreenVerdict', () => {
  it.each([
    ['isJob', 0.09, true],
    ['isJob', 0.1, false],
    ['isRemote', 0.14, true],
    ['isRemote', 0.15, false],
    ['requiresGovEligibility', 0.81, true],
    ['requiresGovEligibility', 0.8, false],
    ['requiresOtherLanguage', 0.81, true],
    ['requiresOtherLanguage', 0.8, false],
    ['belowMinSalary', 0.81, true],
    ['belowMinSalary', 0.8, false],
  ] as const)('%s at %s drops: %s', (field, probability, isDropped) => {
    const verdict = prescreenVerdict({ ...KEEP, [field]: probability }, ALL_GATES);
    expect(verdict).toEqual(isDropped ? { field, probability } : null);
  });

  it('names the first field in gate order when several cross', () => {
    const answers = { ...KEEP, isJob: 0.01, isRemote: 0.01, belowMinSalary: 0.99 };
    expect(prescreenVerdict(answers, ALL_GATES)).toEqual({ field: 'isJob', probability: 0.01 });
  });

  it('keeps gate order isJob, isRemote, gov, language, salary', () => {
    expect(PRESCREEN_FIELDS).toEqual([
      'isJob',
      'isRemote',
      'requiresGovEligibility',
      'requiresOtherLanguage',
      'belowMinSalary',
    ]);
  });

  it('never drops on an inactive gate, at either extreme', () => {
    const off: PrescreenGates = {
      isRemote: false,
      requiresOtherLanguage: false,
      belowMinSalary: false,
    };
    const answers = { ...KEEP, isRemote: 0, requiresOtherLanguage: 1, belowMinSalary: 1 };
    expect(prescreenVerdict(answers, off)).toBeNull();
  });

  it('still drops on gov eligibility, which has no off switch', () => {
    const off: PrescreenGates = {
      isRemote: false,
      requiresOtherLanguage: false,
      belowMinSalary: false,
    };
    expect(prescreenVerdict({ ...KEEP, requiresGovEligibility: 1 }, off)).toEqual({
      field: 'requiresGovEligibility',
      probability: 1,
    });
  });

  it('returns null when nothing crosses', () => {
    expect(prescreenVerdict(KEEP, ALL_GATES)).toBeNull();
  });
});

describe('buildPrescreenQuestions', () => {
  it('fills the placeholders from config', () => {
    const questions = buildPrescreenQuestions();
    const text = JSON.stringify(questions);
    expect(text).not.toMatch(/\{\{\w+\}\}/);
    expect(questions.requiresOtherLanguage.instructions).toContain('English, Russian');
    expect(questions.belowMinSalary.instructions).toContain('5000');
    expect(questions.belowMinSalary.criteria.true).toContain('60000');
    expect(Object.keys(questions)).toEqual([...PRESCREEN_FIELDS]);
    for (const field of PRESCREEN_FIELDS) expect(questions[field].type).toBe('noul');
  });

  it('asks the shipped questions when PRESCREEN_PROMPT is blank', () => {
    config.prescreenPrompt = '';
    expect(buildPrescreenQuestions()).toEqual(buildPrescreenQuestions(DEFAULT_PRESCREEN_QUESTIONS));
  });

  it('asks the configured wording, placeholders filled', () => {
    const custom = {
      ...DEFAULT_PRESCREEN_QUESTIONS,
      requiresOtherLanguage: {
        instructions: 'Edited: a language other than {{langs}}?',
        criteria: { true: 'edited yes', false: 'edited no, only {{langs}}' },
      },
    };
    config.prescreenPrompt = renderPrescreenPrompt(custom);
    const questions = buildPrescreenQuestions();
    expect(questions.requiresOtherLanguage).toEqual({
      type: 'noul',
      instructions: 'Edited: a language other than English, Russian?',
      criteria: { true: 'edited yes', false: 'edited no, only English, Russian' },
    });
    expect(questions.isJob).toEqual(buildPrescreenQuestions(DEFAULT_PRESCREEN_QUESTIONS).isJob);
  });

  // An environment variable reaches config without passing the settings schema.
  it('falls back to the shipped questions on an unparseable text, warning once', () => {
    config.prescreenPrompt = '# isJob\nno criteria here';
    const defaults = buildPrescreenQuestions(DEFAULT_PRESCREEN_QUESTIONS);
    expect(buildPrescreenQuestions()).toEqual(defaults);
    expect(buildPrescreenQuestions()).toEqual(defaults);
    const warnings = vi.mocked(log).mock.calls.filter(([, level]) => level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0][0]).toContain('PRESCREEN_PROMPT');
  });
});

describe('askPrescreen', () => {
  it('posts the posting and the five questions to the Decisions API', async () => {
    await askPrescreen('A posting');
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toBe(DECISIONS_URL);
    expect(call.headers.Authorization).toBe('Bearer sk-or-test');
    expect(call.body.model).toBe('typesafe/jev-1.14');
    expect(call.body.state).toEqual({ posting: 'A posting' });
    const questions = call.body.questions as Record<string, { type: string; instructions: string }>;
    expect(Object.keys(questions)).toEqual([...PRESCREEN_FIELDS]);
    expect(JSON.stringify(questions)).not.toContain('{{minMonthly}}');
  });

  it('cuts the page text to the model call budget', async () => {
    config.llm.maxPageChars = 10;
    await askPrescreen('x'.repeat(50));
    expect((calls[0].body.state as { posting: string }).posting).toHaveLength(10);
  });

  it.each([
    ['a trailing slash', `${BASE_URL}/`],
    ['a full chat endpoint', `${BASE_URL}/v1/chat/completions`],
  ])('derives the endpoint from a url with %s', async (_label, url) => {
    config.openrouter.url = url;
    await askPrescreen('A posting');
    expect(calls[0].url).toBe(DECISIONS_URL);
  });

  it('returns the five probabilities and the cost', async () => {
    stubFetch(() => okResponse(answersBody({ ...KEEP, isRemote: 0.05 }, 0.0002)));
    expect(await askPrescreen('A posting')).toEqual({
      answers: { ...KEEP, isRemote: 0.05 },
      cost: 0.0002,
    });
  });

  it.each([
    ['an error body', { error: { message: 'model not found', code: 400 } }],
    ['a missing field', answersBody({ isJob: 0.9, isRemote: 0.9 })],
    ['a non-number', { answers: { ...answersBody(KEEP).answers, isJob: { noul: 'high' } } }],
    ['a probability outside 0..1', answersBody({ ...KEEP, isJob: 3 })],
    ['no answers at all', { usage: { cost: 0 } }],
  ])('returns null for %s', async (_label, body) => {
    stubFetch(() => okResponse(body));
    expect(await askPrescreen('A posting')).toBeNull();
  });

  it('returns null when fetch throws', async () => {
    stubFetch(() => {
      throw new Error('ECONNRESET');
    });
    expect(await askPrescreen('A posting')).toBeNull();
  });

  it('returns null on a timeout', async () => {
    stubFetch(
      (signal) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason))),
    );
    expect(await askPrescreen('A posting', { timeoutMs: 20 })).toBeNull();
  });

  it('switches itself off after a 404, so the next call sends nothing', async () => {
    stubFetch(() => okResponse({ error: { message: 'Not Found' } }, 404));
    expect(await askPrescreen('A posting')).toBeNull();
    expect(await askPrescreen('A posting')).toBeNull();
    expect(calls).toHaveLength(1);
    expect(vi.mocked(log)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(log).mock.calls[0][1]).toBe('warn');
  });

  it.each([400, 500])('keeps asking after a %s', async (status) => {
    stubFetch(() => okResponse({ error: { message: 'upstream' } }, status));
    await askPrescreen('A posting');
    await askPrescreen('A posting');
    expect(calls).toHaveLength(2);
  });
});

describe('prescreenJob', () => {
  it.each([
    ['the model is blank', () => (config.openrouter.prescreenModel = '')],
    ['the API key is blank', () => (config.openrouter.apiKey = '')],
    ['the merged prompt is not configured', () => (config.mergedPrompt = '  ')],
  ])('returns null without fetching when %s', async (_label, unset) => {
    unset();
    expect(await prescreenJob('https://x.test/1', 'A posting', ALL_GATES)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('returns the drop the answers cross', async () => {
    stubFetch(() => okResponse(answersBody({ ...KEEP, belowMinSalary: 0.95 })));
    expect(await prescreenJob('https://x.test/1', 'A posting', ALL_GATES)).toEqual({
      field: 'belowMinSalary',
      probability: 0.95,
    });
  });

  it('fails open when the call fails', async () => {
    stubFetch(() => okResponse({ error: { message: 'upstream' } }, 500));
    expect(await prescreenJob('https://x.test/1', 'A posting', ALL_GATES)).toBeNull();
  });
});
