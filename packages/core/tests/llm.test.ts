import { describe, it, expect, vi, beforeEach } from 'vitest';

// The model as the classifier reaches it: one OpenAI-compatible POST /v1/chat/completions
// per job, MERGED_PROMPT answering every gate. fetch is mocked and answers from `state`.
const BASE_URL = 'https://openrouter.ai/api';

// Mutable per-test knobs, hoisted so the config/fetch mocks can read them.
const state = vi.hoisted(() => ({
  apiKey: 'sk-or-test',
  paidModel: 'vendor/model',
  mergedPrompt: 'FACT 3 — hiringScope. Report all facts as JSON.',
  minMonthlySalaryUsd: 0,
  checkLanguageRequirements: false,
  excludedLocations: [] as string[],
  maxPageChars: 1000,
  timeoutMs: 30_000,
  chatStatus: 200,
  chatContent: '{"isJob": true}',
  // What an error status answers with.
  chatErrorBody: 'chat error',
  // An error inside a 200, the way OpenRouter reports running out of credit.
  chatError: '',
  // 'none' = answer normally; 'headers' = never respond; 'body' = respond, then
  // stall reading the body. Both stalls settle only when the request is aborted.
  chatStall: 'none' as 'none' | 'headers' | 'body',
  finish: 'stop' as string | null,
  calls: [] as Array<{
    url: string;
    body: Record<string, unknown>;
    headers: Record<string, string>;
    signal?: AbortSignal;
  }>,
}));

vi.mock('#src/config.js', () => ({
  config: {
    get openrouter() {
      return { url: BASE_URL, apiKey: state.apiKey, paidModel: state.paidModel };
    },
    get llm() {
      return { maxPageChars: state.maxPageChars, timeoutMs: state.timeoutMs };
    },
    get mergedPrompt() {
      return state.mergedPrompt;
    },
    get minMonthlySalaryUsd() {
      return state.minMonthlySalaryUsd;
    },
    get checkLanguageRequirements() {
      return state.checkLanguageRequirements;
    },
    get excludedLocations() {
      return state.excludedLocations;
    },
    locationLlmFallback: true,
    allowedLanguages: ['English'],
    // Read by scoreRemote() when it turns the model's facts into a verdict.
    allowedLocations: ['georgia'],
    remoteScopeMinLocations: 3,
    // The prompt lists these, and scoreRelevance() reads the policy the same way.
    areas: 'frontend: browser UI\nfullstack: UI and a Node server',
    relevantAreas: ['frontend', 'fullstack'],
    minRelevantShare: 50,
  },
}));

vi.mock('#src/notifier.js', () => ({ notifyDesktop: vi.fn() }));

vi.mock('#src/debug.js', () => ({ log: vi.fn() }));

type Call = (typeof state.calls)[number];
const lastCall = (): Call => state.calls[state.calls.length - 1];
const messagesOf = (call: Call) => call.body.messages as Array<{ role: string; content: string }>;

/** A request that never answers: settles only when its signal aborts, as undici does. */
const untilAborted = (signal?: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason));
  });

function answerBody(signal?: AbortSignal): unknown {
  if (state.chatStall === 'body') return untilAborted(signal);
  if (state.chatError) return { error: { message: state.chatError } };
  return { choices: [{ message: { content: state.chatContent }, finish_reason: state.finish }] };
}

beforeEach(() => {
  // A fresh module registry each test, so the credit alert and the model's streak start clear.
  vi.resetModules();
  vi.clearAllMocks();
  state.apiKey = 'sk-or-test';
  state.paidModel = 'vendor/model';
  state.mergedPrompt = 'FACT 3 — hiringScope. Report all facts as JSON.';
  state.minMonthlySalaryUsd = 0;
  state.checkLanguageRequirements = false;
  state.excludedLocations = [];
  state.maxPageChars = 1000;
  state.timeoutMs = 30_000;
  state.chatStatus = 200;
  state.chatContent = '{"isJob": true}';
  state.chatErrorBody = 'chat error';
  state.chatError = '';
  state.chatStall = 'none';
  state.finish = 'stop';
  state.calls = [];

  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (
        url: string,
        init: { body: string; headers?: Record<string, string>; signal?: AbortSignal },
      ) => {
        state.calls.push({
          url: String(url),
          body: JSON.parse(init.body) as Record<string, unknown>,
          headers: init.headers ?? {},
          signal: init.signal,
        });
        if (state.chatStall === 'headers') return untilAborted(init.signal);
        return {
          ok: state.chatStatus >= 200 && state.chatStatus < 300,
          status: state.chatStatus,
          text: async (): Promise<string> => state.chatErrorBody,
          json: async () => answerBody(init.signal),
        };
      },
    ),
  );
});

describe('one merged call per job', () => {
  it('answers every gate from a single call', async () => {
    state.minMonthlySalaryUsd = 3000;
    state.checkLanguageRequirements = true;
    state.chatContent = JSON.stringify({
      isJob: true,
      isRemote: true,
      hiringScope: 'worldwide',
      locations: [],
      area: 'frontend',
      requiresGovEligibility: false,
      requiresOtherLanguage: false,
      belowMinSalary: true,
    });
    const llm = await import('#src/llm.js');
    const url = 'https://example.com/1';

    const answers = await llm.withJobFacts(async () => ({
      language: await llm.classifyJobLanguageReq(url, 'text'),
      job: await llm.classifyJobPage(url, 'text'),
      remote: await llm.classifyIsRemote(url, 'text'),
      relevance: await llm.classifyJobRelevance(url, 'text'),
      eligibility: await llm.classifyJobEligibility(url, 'text'),
      salary: await llm.classifyJobSalary(url, 'text'),
    }));

    expect(state.calls).toHaveLength(1);
    expect(answers).toEqual({
      language: { requiresOtherLanguage: false },
      job: { isJob: true },
      remote: expect.objectContaining({ isRemote: true, geoOk: true }),
      relevance: { isRelevant: true },
      eligibility: { requiresGovEligibility: false },
      salary: { belowMinSalary: true },
    });
  });

  it('sends MERGED_PROMPT as the system message', async () => {
    const { classifyJobPage } = await import('#src/llm.js');
    await classifyJobPage('https://example.com/1', 'text');
    expect(messagesOf(lastCall())[0]).toEqual({
      role: 'system',
      content: 'FACT 3 — hiringScope. Report all facts as JSON.',
    });
  });
});

describe('a blank MERGED_PROMPT', () => {
  it('turns every model gate off, and asks nothing', async () => {
    state.mergedPrompt = '';
    state.minMonthlySalaryUsd = 3000;
    state.checkLanguageRequirements = true;
    const llm = await import('#src/llm.js');
    const url = 'https://example.com/1';

    expect(await llm.classifyJobPage(url, 'text')).toEqual({ isJob: true });
    expect(await llm.classifyIsRemote(url, 'text')).toMatchObject({
      isRemote: true,
      geoOk: true,
      reason: 'disabled',
    });
    expect(await llm.classifyJobRelevance(url, 'text')).toEqual({ isRelevant: true });
    expect(await llm.classifyJobEligibility(url, 'text')).toEqual({
      requiresGovEligibility: false,
    });
    expect(await llm.classifyJobSalary(url, 'text')).toEqual({ belowMinSalary: false });
    expect(await llm.classifyJobLanguageReq(url, 'text')).toEqual({
      requiresOtherLanguage: false,
    });
    expect(state.calls).toHaveLength(0);
  });
});

describe('llmInUse', () => {
  it('is true while MERGED_PROMPT is set', async () => {
    const { llmInUse } = await import('#src/llm.js');
    expect(llmInUse()).toBe(true);
  });

  it('is false with MERGED_PROMPT blank and no place to exclude', async () => {
    state.mergedPrompt = '';
    const { llmInUse } = await import('#src/llm.js');
    expect(llmInUse()).toBe(false);
  });

  it('is true with MERGED_PROMPT blank when a place may need the model to place it', async () => {
    state.mergedPrompt = '';
    state.excludedLocations = ['india'];
    const { llmInUse } = await import('#src/llm.js');
    expect(llmInUse()).toBe(true);
  });
});

describe('the request', () => {
  it('is an OpenAI-compatible chat call with Bearer auth, the model and JSON mode', async () => {
    const { classifyJobPage } = await import('#src/llm.js');
    await classifyJobPage('https://example.com/jobs/1', 'React role');

    expect(lastCall().url).toBe(`${BASE_URL}/v1/chat/completions`);
    expect(lastCall().headers.Authorization).toBe('Bearer sk-or-test');
    expect(lastCall().body).toMatchObject({
      model: 'vendor/model',
      response_format: { type: 'json_object' },
      stream: false,
    });
    expect(messagesOf(lastCall())[1]).toEqual({
      role: 'user',
      content: 'URL: https://example.com/jobs/1\n\nReact role',
    });
  });

  it('caps the posting at LLM_MAX_PAGE_CHARS, URL line included', async () => {
    const { classifyJobPage } = await import('#src/llm.js');
    await classifyJobPage('https://example.com/jobs/1', 'x'.repeat(5000));
    expect(messagesOf(lastCall())[1].content).toHaveLength(state.maxPageChars);
  });
});

describe('reading the answer', () => {
  it.each([
    ['{"isJob": false}', false],
    ['{"isJob": "false"}', false],
    ['{"isJob": "true"}', true],
    // Missing closing brace, mended by jsonrepair.
    ['{"isJob": true', true],
  ])('reads %s as isJob=%s', async (content, isJob) => {
    state.chatContent = content;
    const { classifyJobPage } = await import('#src/llm.js');
    expect(await classifyJobPage('https://example.com/1', 'text')).toEqual({ isJob });
  });

  it('scores the relevance facts rather than trusting a boolean', async () => {
    state.chatContent = '{"area": "backend", "isRelevant": true}';
    const { classifyJobRelevance } = await import('#src/llm.js');
    expect(await classifyJobRelevance('https://example.com/1', 'text')).toEqual({
      isRelevant: false,
    });
  });

  it('is null when the transport fails', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const { classifyJobPage } = await import('#src/llm.js');
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
  });
});

// A model that answers `{}` parses fine but says nothing. Scoring that as a set of
// false verdicts would DROP the job (isRemote=false); it must fail open instead.
describe('factless answers fail open', () => {
  it('rejects an empty object', async () => {
    state.chatContent = '{}';
    const { classifyIsRemote } = await import('#src/llm.js');
    expect(await classifyIsRemote('https://example.com/1', 'text')).toBeNull();
  });

  it('reads an answer with no isRemote as silence, not a "no"', async () => {
    state.chatContent = '{"isJob": true, "hiringScope": "limited", "locations": ["Germany"]}';
    const { classifyIsRemote } = await import('#src/llm.js');
    expect(await classifyIsRemote('https://example.com/1', 'text')).toBeNull();
  });

  it('still scores an answer that does carry isRemote', async () => {
    state.chatContent = '{"isRemote": true, "hiringScope": "worldwide", "locations": []}';
    const { classifyIsRemote } = await import('#src/llm.js');
    expect(await classifyIsRemote('https://example.com/1', 'text')).toMatchObject({
      isRemote: true,
      geoOk: true,
    });
  });
});

describe('a model that is not set', () => {
  it.each([
    ['', 'vendor/model', 'OPENROUTER_API_KEY'],
    ['sk-or-test', '', 'OPENROUTER_PAID_MODEL'],
  ])('with key "%s" and model "%s" names %s', async (apiKey, paidModel, missing) => {
    state.apiKey = apiKey;
    state.paidModel = paidModel;
    const { getLlmConn } = await import('#src/llm.js');
    expect(() => getLlmConn()).toThrow(missing);
  });

  // Asking again gets the same answer, so the worker holds the queue at the first job.
  it('asks nothing, and reads as a refusal', async () => {
    state.apiKey = '';
    const { classifyJobPage } = await import('#src/llm.js');
    const { getLastModelError } = await import('#src/model-health.js');

    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(state.calls).toHaveLength(0);
    expect(getLastModelError()).toMatchObject({ isRefused: true });
  });
});

// A model name OpenRouter does not know answered 400 to every call on 2026-09-28, and the
// worker waited for a second job that never reached the model.
describe('an answer the provider will give every time', () => {
  it.each([
    [400, '{"error":{"message":"z-ai/glm-5.3-flash1 is not a valid model ID","code":400}}', true],
    [401, '{"error":{"message":"No auth credentials found","code":401}}', true],
    [402, '{"error":{"message":"Insufficient credits","code":402}}', true],
    [404, '{"error":{"message":"No endpoints found for z-ai/glm-5.3-flash.","code":404}}', true],
    [400, '{"error":{"message":"maximum context length is 8192 tokens","code":400}}', false],
    // The worker tries an unanswered job again after LLM_RETRY_MS; nothing retries sooner.
    [429, '{"error":{"message":"Rate limit exceeded","code":429}}', false],
    [500, '{"error":{"message":"Internal Server Error","code":500}}', false],
  ])('reads HTTP %i %s as a refusal: %s', async (status, body, isRefused) => {
    state.chatStatus = status;
    state.chatErrorBody = body;
    const { classifyJobPage } = await import('#src/llm.js');
    const { getLastModelError } = await import('#src/model-health.js');

    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(state.calls).toHaveLength(1);
    expect(getLastModelError()).toEqual({ message: expect.stringContaining(body), isRefused });
  });
});

// Every call fails until a top-up: five workers hitting it at once must not raise five alerts.
describe('running out of credit', () => {
  it('tells the desktop once, however many calls it fails', async () => {
    state.chatStatus = 402;
    state.chatErrorBody = '{"error":{"message":"Insufficient credits","code":402}}';
    const { classifyJobPage } = await import('#src/llm.js');
    const { notifyDesktop } = await import('#src/notifier.js');

    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(await classifyJobPage('https://example.com/2', 'text')).toBeNull();
    expect(notifyDesktop).toHaveBeenCalledOnce();
  });

  it('reads a 200 carrying the credit message the same way', async () => {
    state.chatError = 'This request requires more credits, or fewer max_tokens.';
    const { classifyJobPage } = await import('#src/llm.js');
    const { notifyDesktop } = await import('#src/notifier.js');
    const { getLastModelError } = await import('#src/model-health.js');

    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(getLastModelError()).toMatchObject({ isRefused: true });
    expect(notifyDesktop).toHaveBeenCalledOnce();
  });

  it('tells the desktop again once the model has answered in between', async () => {
    state.chatStatus = 402;
    const { classifyJobPage } = await import('#src/llm.js');
    const { notifyDesktop } = await import('#src/notifier.js');

    await classifyJobPage('https://example.com/1', 'text');
    state.chatStatus = 200;
    await classifyJobPage('https://example.com/2', 'text');
    state.chatStatus = 402;
    await classifyJobPage('https://example.com/3', 'text');
    expect(notifyDesktop).toHaveBeenCalledTimes(2);
  });
});

describe('the streak of jobs the model left unanswered', () => {
  // A posting the language gate dropped on the model's answer left the streak running, and
  // the unanswered job after it marked the model down.
  it('ends at a usable answer from any gate, not only the isJob gate', async () => {
    state.chatContent = '{"isRemote": true, "hiringScope": "worldwide", "locations": []}';
    const { classifyIsRemote } = await import('#src/llm.js');
    const { noteUnansweredJob } = await import('#src/model-health.js');

    expect(noteUnansweredJob(1)).toBeNull();
    expect(await classifyIsRemote('https://example.com/2', 'text')).not.toBeNull();
    expect(noteUnansweredJob(3)).toBeNull();
  });

  it('runs on through an answer holding none of the facts asked for', async () => {
    state.chatContent = '{}';
    const { classifyIsRemote } = await import('#src/llm.js');
    const { getLastModelError, noteUnansweredJob } = await import('#src/model-health.js');

    expect(noteUnansweredJob(1)).toBeNull();
    expect(await classifyIsRemote('https://example.com/2', 'text')).toBeNull();
    expect(noteUnansweredJob(3)).toMatchObject({ held: [1, 3] });
    expect(getLastModelError()).toEqual({
      message: 'the model answered with none of the facts asked for',
      isRefused: false,
    });
  });
});

describe('the go-ahead to try the model again', () => {
  // The run a refusal stops declares itself active as it starts, and in 1 e2e run of 4 on
  // 2026-09-29 that report reached the API after the refusal and resumed the held queue.
  it('comes from a fetch run launched after the outage began, not from the run it stopped', async () => {
    const { clearModelOutage, getModelOutage, noteUnansweredJob } =
      await import('#src/model-health.js');
    noteUnansweredJob(1, { isRefused: true, now: 5_000 });

    expect(clearModelOutage(5_000)).toBe(false);
    expect(getModelOutage()).toMatchObject({ since: 5_000, jobs: 1 });
    expect(clearModelOutage(5_001)).toBe(true);
    expect(getModelOutage()).toBeNull();
  });
});

describe('a capped ask', () => {
  it('fails an answer the cap cut short, rather than handing back half an object', async () => {
    const { askModel } = await import('#src/llm.js');
    state.chatContent = '{"searchKeywords": ["Frontend"], "areas": [{"label": "fr';
    state.finish = 'length';
    await expect(askModel('system', 'brief', { maxTokens: 50 })).rejects.toThrow(
      'vendor/model ran past 50 tokens before finishing its answer.',
    );
    // An uncapped call reads whatever came back, as the classifier always has.
    await expect(askModel('system', 'brief')).resolves.toBe(state.chatContent);
  });
});

describe('testModelConnection, the Settings button', () => {
  it('asks the model once, as the classifier asks it, for a few tokens', async () => {
    state.apiKey = 'sk-stored';
    const { testModelConnection } = await import('#src/llm.js');

    expect(await testModelConnection('z-ai/glm-5.3-flash')).toEqual({
      ok: true,
      ms: expect.any(Number),
    });
    expect(lastCall().url).toBe(`${BASE_URL}/v1/chat/completions`);
    expect(lastCall().headers.Authorization).toBe('Bearer sk-stored');
    expect(lastCall().body).toMatchObject({
      model: 'z-ai/glm-5.3-flash',
      response_format: { type: 'json_object' },
      max_tokens: 16,
    });
  });

  it('uses a key typed into the form over the stored one', async () => {
    state.apiKey = 'sk-stored';
    const { testModelConnection } = await import('#src/llm.js');
    await testModelConnection('z-ai/glm-5.3-flash', 'sk-typed');
    expect(lastCall().headers.Authorization).toBe('Bearer sk-typed');
  });

  it('says what the provider answered, and leaves the classifier as it was', async () => {
    state.chatStatus = 400;
    state.chatErrorBody =
      '{"error":{"message":"z-ai/glm-5.3-flash1 is not a valid model ID","code":400}}';
    const { testModelConnection } = await import('#src/llm.js');
    const { getLastModelError } = await import('#src/model-health.js');

    expect(await testModelConnection('z-ai/glm-5.3-flash1')).toEqual({
      ok: false,
      ms: expect.any(Number),
      error: `400: ${state.chatErrorBody}`,
    });
    expect(getLastModelError()).toBeNull();
  });

  // Node's fetch refuses such a header with an error quoting it, key and all, and that
  // error went back in the answer to anyone who could reach the API.
  it('sends no key holding a line break, and says so without quoting it', async () => {
    const { testModelConnection } = await import('#src/llm.js');
    const result = await testModelConnection('z-ai/glm-5.3-flash', 'sk-or-secret\npasted');

    expect(result).toEqual({
      ok: false,
      ms: expect.any(Number),
      error: 'The OpenRouter API key holds a space or a line break; enter it again.',
    });
    expect(state.calls).toHaveLength(0);
  });

  it('asks nothing without a key', async () => {
    state.apiKey = '';
    const { testModelConnection } = await import('#src/llm.js');
    expect(await testModelConnection('z-ai/glm-5.3-flash')).toEqual({
      ok: false,
      ms: 0,
      error: 'No OpenRouter API key is set.',
    });
    expect(state.calls).toHaveLength(0);
  });
});

// A provider that accepts the connection and then goes quiet must not wedge the
// caller — classify workers await these serially, so one unbounded call stalls the
// whole queue. Every chat request carries an LLM_TIMEOUT_MS deadline instead.
describe('request timeout', () => {
  it('sends an abort signal with every chat request', async () => {
    const { classifyJobPage } = await import('#src/llm.js');
    await classifyJobPage('https://example.com/1', 'text');
    expect(lastCall().signal).toBeInstanceOf(AbortSignal);
  });

  it('fails open when the provider never sends a response', async () => {
    state.timeoutMs = 30;
    state.chatStall = 'headers';
    const { classifyJobPage } = await import('#src/llm.js');
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
  });

  it('fails open when the response body stalls mid-stream', async () => {
    state.timeoutMs = 30;
    state.chatStall = 'body';
    const { classifyJobPage } = await import('#src/llm.js');
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
  });

  it('logs the deadline it blew, not a bare "operation was aborted"', async () => {
    state.timeoutMs = 30;
    state.chatStall = 'headers';
    const { log } = await import('#src/debug.js');
    const { classifyJobPage } = await import('#src/llm.js');
    await classifyJobPage('https://example.com/1', 'text');
    const messages = vi.mocked(log).mock.calls.map(([m]) => m);
    expect(messages.some((m) => /timed out after \d+s \(model vendor\/model\)/.test(m))).toBe(true);
  });
});
