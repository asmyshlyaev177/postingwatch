import { describe, it, expect, vi, beforeEach } from 'vitest';

// Exercises the local → OpenRouter → hard-fail endpoint cascade (resolveLlmConn)
// and the third-party request shape (Bearer auth + `model` field, no llm-queue
// extensions). fetch is mocked and routed by URL: `/health` = local llm-queue,
// `/v1/models` = the provider model list, `/chat/completions` = the chat call.
const LOCAL_URL = 'http://localhost:11500';
const OR_URL = 'https://openrouter.ai/api';

// Mutable per-test knobs, hoisted so the config/fetch mocks can read them.
const state = vi.hoisted(() => ({
  localUp: true,
  orApiKey: 'sk-or-test',
  orModel: '',
  orPaidModel: '',
  orModelsOk: true,
  orModelsData: [] as Array<{
    id?: string;
    pricing?: { prompt?: string; completion?: string };
    supported_parameters?: string[];
    architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  }>,
  chatStatus: 200,
  // When non-empty, each /chat/completions call dequeues one status here (for
  // 429-then-200 sequences); otherwise chatStatus is used.
  chatStatusQueue: [] as number[],
  chatContent: '{"isJob": true}',
  // What an error status answers with.
  chatErrorBody: 'chat error',
  rateLimitResetMs: 0, // value returned in the X-RateLimit-Reset header on a 429
  rateLimitWaitMs: 70_000,
  timeoutMs: 90_000, // config.ollama.timeoutMs — the per-request response deadline
  // 'none' = answer normally; 'headers' = never respond; 'body' = respond, then
  // stall reading the body. Both stalls settle only when the request is aborted.
  chatStall: 'none' as 'none' | 'headers' | 'body',
  jobPrompt: 'Is this a job? Reply {"isJob": true/false}',
  mergedPrompt: 'FACT 3 — hiringScope. Report all facts as JSON.',
  isRemotePrompt: '', // '' disables the gate; the factless-answer suite sets it
  // The last POST /chat/completions {url, body, headers}, for assertions.
  lastChat: null as null | {
    url: string;
    body: Record<string, unknown>;
    headers: Record<string, string>;
    signal?: AbortSignal;
  },
}));

vi.mock('#src/config.js', () => ({
  config: {
    get llmqUrl() {
      return LOCAL_URL;
    },
    get openrouter() {
      return {
        url: OR_URL,
        apiKey: state.orApiKey,
        model: state.orModel,
        paidModel: state.orPaidModel,
        rateLimitWaitMs: state.rateLimitWaitMs,
      };
    },
    get ollama() {
      return {
        url: 'http://localhost:11434',
        model: 'test-model',
        numCtx: 2000,
        maxPageChars: 1000,
        timeoutMs: state.timeoutMs,
      };
    },
    get jobPrompt() {
      return state.jobPrompt;
    },
    // Read by buildMergedPrompt() on the paid route. Salary stays 0 so these
    // tests keep every gate but jobPrompt disabled (see the llmInUse suite).
    allowedLanguages: ['English'],
    minMonthlySalaryUsd: 0,
    get mergedPrompt() {
      return state.mergedPrompt;
    },
    get isRemotePrompt() {
      return state.isRemotePrompt;
    },
    // Read by scoreRemote() when it turns the model's facts into a verdict.
    allowedLocations: ['georgia'],
    remoteScopeMinLocations: 3,
  },
}));

vi.mock('#src/notifier.js', () => ({ notifyDesktop: vi.fn() }));

vi.mock('#src/debug.js', () => ({ log: vi.fn() }));

beforeEach(() => {
  // Fresh module registry each test so activeConn / free-rotation singletons in
  // ollama.ts reset — resolveLlmConn is stateful by design.
  vi.resetModules();
  vi.clearAllMocks();
  state.localUp = true;
  state.orApiKey = 'sk-or-test';
  state.orModel = '';
  state.orPaidModel = '';
  state.orModelsOk = true;
  state.orModelsData = [];
  state.chatStatus = 200;
  state.chatStatusQueue = [];
  state.chatContent = '{"isJob": true}';
  state.chatErrorBody = 'chat error';
  state.rateLimitResetMs = 0;
  state.rateLimitWaitMs = 70_000;
  state.timeoutMs = 30_000;
  state.chatStall = 'none';
  state.jobPrompt = 'Is this a job? Reply {"isJob": true/false}';
  state.mergedPrompt = 'FACT 3 — hiringScope. Report all facts as JSON.';
  state.isRemotePrompt = '';
  state.lastChat = null;

  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (
        url: string,
        init?: { body?: string; headers?: Record<string, string>; signal?: AbortSignal },
      ) => {
        const u = String(url);
        // A request that never answers: settles only when its signal aborts, the
        // same way undici surfaces an AbortSignal.timeout deadline.
        const untilAborted = (): Promise<never> =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
          });
        if (u.endsWith('/health')) return { ok: state.localUp };
        if (u.endsWith('/models')) {
          return {
            ok: state.orModelsOk,
            status: state.orModelsOk ? 200 : 502,
            text: async (): Promise<string> => 'models error',
            json: async () => ({ data: state.orModelsData }),
          };
        }
        if (u.endsWith('/chat/completions')) {
          state.lastChat = {
            url: u,
            body: JSON.parse(init!.body!) as Record<string, unknown>,
            headers: init!.headers ?? {},
            signal: init?.signal,
          };
          if (state.chatStall === 'headers') return untilAborted();
          const status = state.chatStatusQueue.length
            ? state.chatStatusQueue.shift()!
            : state.chatStatus;
          return {
            ok: status >= 200 && status < 300,
            status,
            headers: {
              get: (h: string) =>
                h.toLowerCase() === 'x-ratelimit-reset' && state.rateLimitResetMs
                  ? String(state.rateLimitResetMs)
                  : null,
            },
            text: async (): Promise<string> => state.chatErrorBody,
            json: async () =>
              state.chatStall === 'body'
                ? untilAborted()
                : { choices: [{ message: { content: state.chatContent } }] },
          };
        }
        throw new Error(`unexpected fetch to ${u}`);
      },
    ),
  );
});

// A model name OpenRouter does not know answered 400 to every call on 2026-09-28, and the
// worker waited for a second job that never reached the model.
describe('an answer the provider will give every time', () => {
  it.each([
    [400, '{"error":{"message":"z-ai/glm-5.3-flash1 is not a valid model ID","code":400}}', true],
    [401, '{"error":{"message":"No auth credentials found","code":401}}', true],
    [404, '{"error":{"message":"No endpoints found for z-ai/glm-5.3-flash.","code":404}}', true],
    [400, '{"error":{"message":"maximum context length is 8192 tokens","code":400}}', false],
    [500, '{"error":{"message":"Internal Server Error","code":500}}', false],
  ])('reads HTTP %i %s as a refusal: %s', async (status, body, isRefused) => {
    state.localUp = false;
    state.orModel = 'free/a';
    state.chatStatus = status;
    state.chatErrorBody = body;
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    const { getLastModelError } = await import('#src/model-health.js');
    await resolveLlmConn();

    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(getLastModelError()).toEqual({ message: expect.stringContaining(body), isRefused });
  });
});

describe('the streak of jobs the model left unanswered', () => {
  // A posting the language gate dropped on the model's answer left the streak running, and
  // the unanswered job after it marked the model down.
  it('ends at a usable answer from any gate, not only the isJob gate', async () => {
    state.isRemotePrompt = 'Is it remote?';
    state.chatContent = '{"isRemote": true, "hiringScope": "worldwide", "locations": []}';
    const { resolveLlmConn, classifyIsRemote } = await import('#src/ollama.js');
    const { noteUnansweredJob } = await import('#src/model-health.js');
    await resolveLlmConn();

    expect(noteUnansweredJob(1)).toBeNull();
    expect(await classifyIsRemote('https://example.com/2', 'text')).not.toBeNull();
    expect(noteUnansweredJob(3)).toBeNull();
  });

  it('runs on through an answer holding none of the facts asked for', async () => {
    state.isRemotePrompt = 'Is it remote?';
    state.orPaidModel = 'vendor/paid';
    state.chatContent = '{}';
    const { resolveLlmConn, classifyIsRemote } = await import('#src/ollama.js');
    const { getLastModelError, noteUnansweredJob } = await import('#src/model-health.js');
    await resolveLlmConn();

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

describe('testModelConnection, the Settings button', () => {
  it('asks the model once, as the classifier asks it, for a few tokens', async () => {
    state.orApiKey = 'sk-stored';
    const { testModelConnection } = await import('#src/ollama.js');

    expect(await testModelConnection('z-ai/glm-5.3-flash')).toEqual({
      ok: true,
      ms: expect.any(Number),
    });
    expect(state.lastChat!.url).toBe(`${OR_URL}/v1/chat/completions`);
    expect(state.lastChat!.headers.Authorization).toBe('Bearer sk-stored');
    expect(state.lastChat!.body).toMatchObject({
      model: 'z-ai/glm-5.3-flash',
      response_format: { type: 'json_object' },
      max_tokens: 16,
    });
  });

  it('uses a key typed into the form over the stored one', async () => {
    state.orApiKey = 'sk-stored';
    const { testModelConnection } = await import('#src/ollama.js');
    await testModelConnection('z-ai/glm-5.3-flash', 'sk-typed');
    expect(state.lastChat!.headers.Authorization).toBe('Bearer sk-typed');
  });

  it('says what the provider answered, and leaves the classifier as it was', async () => {
    state.chatStatus = 400;
    state.chatErrorBody =
      '{"error":{"message":"z-ai/glm-5.3-flash1 is not a valid model ID","code":400}}';
    const { testModelConnection } = await import('#src/ollama.js');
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
    const { testModelConnection } = await import('#src/ollama.js');
    const result = await testModelConnection('z-ai/glm-5.3-flash', 'sk-or-secret\npasted');

    expect(result).toEqual({
      ok: false,
      ms: expect.any(Number),
      error: 'The OpenRouter API key holds a space or a line break; enter it again.',
    });
    expect(state.lastChat).toBeNull();
  });

  it('asks nothing without a key', async () => {
    state.orApiKey = '';
    const { testModelConnection } = await import('#src/ollama.js');
    expect(await testModelConnection('z-ai/glm-5.3-flash')).toEqual({
      ok: false,
      ms: 0,
      error: 'No OpenRouter API key is set.',
    });
    expect(state.lastChat).toBeNull();
  });
});

const freeModel = (id: string) => ({
  id,
  pricing: { prompt: '0', completion: '0' },
  supported_parameters: ['response_format'],
});

describe('resolveLlmConn cascade', () => {
  it('picks the local llm-queue when /health is up', async () => {
    state.localUp = true;
    const { resolveLlmConn } = await import('#src/ollama.js');
    const conn = await resolveLlmConn();
    expect(conn.isLocal).toBe(true);
    expect(conn.serviceUrl).toBe(LOCAL_URL);
  });

  it('falls back to OpenRouter (explicit model) when local is down', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = 'google/gemma-3-27b-it';
    const { resolveLlmConn } = await import('#src/ollama.js');
    const conn = await resolveLlmConn();
    expect(conn.isLocal).toBe(false);
    expect(conn.serviceUrl).toBe(OR_URL);
    expect(conn.model).toBe('google/gemma-3-27b-it');
  });

  it('seeds free-model rotation from /v1/models when the OpenRouter model is blank', async () => {
    state.localUp = false;
    state.orModel = '';
    state.orModelsData = [
      freeModel('free/a'),
      // Paid model — filtered out.
      { id: 'paid/b', pricing: { prompt: '0.001', completion: '0' } },
    ];
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    const conn = await resolveLlmConn();
    expect(conn.isLocal).toBe(false);
    await classifyJobPage('https://example.com/jobs/1', 'React role');
    expect(state.lastChat!.body.model).toBe('free/a');
  });

  it('hard-fails when local is down and no OpenRouter key is set', async () => {
    state.localUp = false;
    state.orApiKey = '';
    const { resolveLlmConn } = await import('#src/ollama.js');
    await expect(resolveLlmConn()).rejects.toThrow(/No LLM endpoint available/);
    await expect(resolveLlmConn()).rejects.toThrow(/no OPENROUTER_API_KEY/);
  });

  it('hard-fails when local is down and the OpenRouter model list is unreachable', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModelsOk = false;
    const { resolveLlmConn } = await import('#src/ollama.js');
    await expect(resolveLlmConn()).rejects.toThrow(/could not be reached/);
  });

  it('hard-fails when local is down and OpenRouter exposes no usable free model', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = '';
    state.orModelsData = [{ id: 'paid/only', pricing: { prompt: '0.002', completion: '0.001' } }];
    const { resolveLlmConn } = await import('#src/ollama.js');
    await expect(resolveLlmConn()).rejects.toThrow(/No LLM endpoint available/);
  });
});

describe('request shape per connection', () => {
  it('local request omits auth + model and sends the llm-queue extensions', async () => {
    state.localUp = true;
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    await classifyJobPage('https://example.com/jobs/1', 'React role');
    expect(state.lastChat!.url).toBe(`${LOCAL_URL}/v1/chat/completions`);
    expect(state.lastChat!.headers.Authorization).toBeUndefined();
    expect(state.lastChat!.body.model).toBeUndefined();
    expect(state.lastChat!.body.numCtx).toBe(2000);
    expect(state.lastChat!.body.priority).toBe(false);
  });

  it('OpenRouter request sends Bearer auth + model and drops the llm-queue extensions', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-xyz';
    state.orModel = 'vendor/model';
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    await classifyJobPage('https://example.com/jobs/1', 'React role');
    expect(state.lastChat!.url).toBe(`${OR_URL}/v1/chat/completions`);
    expect(state.lastChat!.headers.Authorization).toBe('Bearer sk-xyz');
    expect(state.lastChat!.body.model).toBe('vendor/model');
    expect(state.lastChat!.body.numCtx).toBeUndefined();
    expect(state.lastChat!.body.priority).toBeUndefined();
  });
});

describe('lazy resolution (dashboard / match-phrase path)', () => {
  it('resolves to local on first classify when never pre-resolved', async () => {
    state.localUp = true;
    // No resolveLlmConn() call — the scheduler is not involved on this path.
    const { classifyJobPage } = await import('#src/ollama.js');
    const result = await classifyJobPage('https://example.com/jobs/1', 'React role');
    expect(result).toEqual({ isJob: true });
    expect(state.lastChat!.url).toBe(`${LOCAL_URL}/v1/chat/completions`);
    expect(state.lastChat!.headers.Authorization).toBeUndefined();
  });

  it('lazily falls back to OpenRouter when local is down', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = 'vendor/model';
    const { classifyJobPage } = await import('#src/ollama.js');
    const result = await classifyJobPage('https://example.com/jobs/1', 'React role');
    expect(result).toEqual({ isJob: true });
    expect(state.lastChat!.url).toBe(`${OR_URL}/v1/chat/completions`);
    expect(state.lastChat!.headers.Authorization).toBe('Bearer sk-live');
  });

  it('fails open (null) rather than crashing when no endpoint is reachable', async () => {
    state.localUp = false;
    state.orApiKey = '';
    const { classifyJobPage } = await import('#src/ollama.js');
    const result = await classifyJobPage('https://example.com/jobs/1', 'React role');
    expect(result).toBeNull();
  });
});

describe('llmInUse', () => {
  it('is true when at least one LLM gate is enabled', async () => {
    state.jobPrompt = 'Is this a job?';
    const { llmInUse } = await import('#src/ollama.js');
    expect(llmInUse()).toBe(true);
  });

  it('is false when every LLM gate is disabled', async () => {
    state.jobPrompt = '';
    const { llmInUse } = await import('#src/ollama.js');
    expect(llmInUse()).toBe(false);
  });
});

describe('free-model rotation', () => {
  it('advances to the next free model after two consecutive failures', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = '';
    state.orModelsData = [freeModel('free/a'), freeModel('free/b')];
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();

    // Two NON-429 failures on 'free/a' → rotate to 'free/b' (ROTATE_AFTER = 2).
    state.chatStatus = 500;
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(state.lastChat!.body.model).toBe('free/a');
    expect(await classifyJobPage('https://example.com/2', 'text')).toBeNull();

    // Next call now targets the rotated model.
    state.chatStatus = 200;
    await classifyJobPage('https://example.com/3', 'text');
    expect(state.lastChat!.body.model).toBe('free/b');
  });

  it('reads no refusal from a free model, which the rotation moves past', async () => {
    state.localUp = false;
    state.orModelsData = [freeModel('free/a'), freeModel('free/b')];
    state.chatStatus = 404;
    state.chatErrorBody = '{"error":{"message":"No endpoints found for free/a.","code":404}}';
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    const { getLastModelError } = await import('#src/model-health.js');
    await resolveLlmConn();

    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(getLastModelError()).toMatchObject({ isRefused: false });
  });

  it('does NOT rotate the free model on a 429 (account-wide rate limit)', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = '';
    state.orModelsData = [freeModel('free/a'), freeModel('free/b')];
    // Reset is far off (no paid model) → each call fails open without rotating.
    state.rateLimitResetMs = Date.now() + 10 * 60_000;
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();

    state.chatStatus = 429;
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(await classifyJobPage('https://example.com/2', 'text')).toBeNull();
    expect(await classifyJobPage('https://example.com/3', 'text')).toBeNull();
    // Still on the first model — 429 rotation is futile, so we never advanced.
    expect(state.lastChat!.body.model).toBe('free/a');
  });
});

describe('rate-limit backoff', () => {
  it('waits out a soon-to-reset window then retries successfully (no paid model)', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = 'vendor/free';
    // First call 429s, the waited retry succeeds.
    state.chatStatusQueue = [429, 200];
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    // Set after the import: a fresh module graph can outlast 40ms under the full suite, and a
    // past reset falls back to the next minute boundary, past the test's timeout.
    state.rateLimitResetMs = Date.now() + 40;
    const result = await classifyJobPage('https://example.com/1', 'text');
    expect(result).toEqual({ isJob: true });
  });

  it('fails open when the reset is beyond the wait cap (e.g. the daily cap)', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = 'vendor/free';
    state.rateLimitWaitMs = 70_000;
    state.rateLimitResetMs = Date.now() + 6 * 60 * 60_000; // 6h out (UTC-midnight daily cap)
    state.chatStatus = 429;
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
  });

  it('does not wait out a cooldown when a paid model is configured', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    state.rateLimitResetMs = Date.now() + 60_000;
    // The paid model 429s once (it is not free-rate-limited, so no wait), retry wins.
    state.chatStatusQueue = [429, 200];
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    const result = await classifyJobPage('https://example.com/1', 'text');
    expect(result).toEqual({ isJob: true });
    expect(state.lastChat!.body.model).toBe('vendor/paid');
  });
});

// OPENROUTER_PAID_MODEL makes OpenRouter the PRIMARY route (one merged prompt per
// job), with the local llm-queue + per-gate prompts as the fallback underneath it.
describe('paid route precedence', () => {
  it('prefers the paid model over a healthy local llm-queue', async () => {
    state.localUp = true;
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    const conn = await resolveLlmConn();
    expect(conn.isLocal).toBe(false);
    expect(conn.merged).toBe(true);
    await classifyJobPage('https://example.com/1', 'text');
    expect(state.lastChat!.url.startsWith(OR_URL)).toBe(true);
    expect(state.lastChat!.body.model).toBe('vendor/paid');
  });

  it('sends the merged prompt on the paid route', async () => {
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    await classifyJobPage('https://example.com/1', 'text');
    const messages = state.lastChat!.body.messages as Array<{ role: string; content: string }>;
    expect(messages[0].content).toContain('FACT 3 — hiringScope');
  });

  it('falls back to the local llm-queue when the paid endpoint is unreachable', async () => {
    state.localUp = true;
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    state.orModelsOk = false; // the /v1/models probe fails → paid route not committed
    const { resolveLlmConn } = await import('#src/ollama.js');
    const conn = await resolveLlmConn();
    expect(conn.isLocal).toBe(true);
    expect(conn.merged).toBe(false);
  });

  it('falls through to local when MERGED_PROMPT is blank', async () => {
    state.localUp = true;
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    state.mergedPrompt = ''; // the paid route has nothing to send
    const { resolveLlmConn } = await import('#src/ollama.js');
    const conn = await resolveLlmConn();
    expect(conn.isLocal).toBe(true);
    expect(conn.merged).toBe(false);
  });

  it('keeps the local route when no paid model is configured', async () => {
    state.localUp = true;
    state.orApiKey = 'sk-live';
    state.orPaidModel = '';
    const { resolveLlmConn } = await import('#src/ollama.js');
    expect((await resolveLlmConn()).isLocal).toBe(true);
  });
});

// A model that answers `{}` parses fine but says nothing. Scoring that as a set of
// false verdicts would DROP the job (isRemote=false); it must fail open instead.
describe('factless answers fail open', () => {
  it('rejects an empty object on the merged route', async () => {
    state.isRemotePrompt = 'Is it remote?';
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    state.chatContent = '{}';
    const { resolveLlmConn, classifyIsRemote } = await import('#src/ollama.js');
    await resolveLlmConn();
    expect(await classifyIsRemote('https://example.com/1', 'text')).toBeNull();
  });

  it('rejects an answer with no isRemote on the local route', async () => {
    state.isRemotePrompt = 'Is it remote?';
    state.localUp = true;
    state.orPaidModel = '';
    state.chatContent = '{"hiringScope": "limited", "locations": ["Germany"]}';
    const { resolveLlmConn, classifyIsRemote } = await import('#src/ollama.js');
    await resolveLlmConn();
    expect(await classifyIsRemote('https://example.com/1', 'text')).toBeNull();
  });

  it('still scores an answer that does carry isRemote', async () => {
    state.isRemotePrompt = 'Is it remote?';
    state.localUp = true;
    state.orPaidModel = '';
    state.chatContent = '{"isRemote": true, "hiringScope": "worldwide", "locations": []}';
    const { resolveLlmConn, classifyIsRemote } = await import('#src/ollama.js');
    await resolveLlmConn();
    expect(await classifyIsRemote('https://example.com/1', 'text')).toMatchObject({
      isRemote: true,
      geoOk: true,
    });
  });
});

// Running out of credit mid-run must be loud AND recoverable: every classifier
// would otherwise fail open and the run would mail out unfiltered jobs.
describe('paid credit exhaustion', () => {
  it('notifies the desktop and demotes to the local llm-queue on a 402', async () => {
    state.localUp = true;
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    state.chatStatusQueue = [402, 200];
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    const { notifyDesktop } = await import('#src/notifier.js');
    await resolveLlmConn();
    const result = await classifyJobPage('https://example.com/1', 'text');
    expect(result).toEqual({ isJob: true });
    // The retry landed on the local llm-queue, which owns its model (no field).
    expect(state.lastChat!.url.startsWith(LOCAL_URL)).toBe(true);
    expect(state.lastChat!.body.model).toBeUndefined();
    expect(notifyDesktop).toHaveBeenCalledOnce();
  });

  it('stays on the per-gate prompts after demoting', async () => {
    state.localUp = true;
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    state.chatStatusQueue = [402, 200];
    const { resolveLlmConn, classifyJobPage, usesMergedPrompt } = await import('#src/ollama.js');
    await resolveLlmConn();
    await classifyJobPage('https://example.com/1', 'text');
    expect(usesMergedPrompt()).toBe(false);
    // The next job asks the per-gate jobPrompt, not the merged one.
    await classifyJobPage('https://example.com/2', 'text');
    const messages = state.lastChat!.body.messages as Array<{ role: string; content: string }>;
    expect(messages[0].content).toBe(state.jobPrompt);
  });

  it('does not demote when the local llm-queue is also down', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orPaidModel = 'vendor/paid';
    state.chatStatus = 402;
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    const { notifyDesktop } = await import('#src/notifier.js');
    await resolveLlmConn();
    // Nothing to demote to → the call fails open rather than looping.
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
    expect(notifyDesktop).toHaveBeenCalledOnce();
  });
});

// A provider that accepts the connection and then goes quiet must not wedge the
// caller — scrape workers await these serially, so one unbounded call stalls the
// whole run. Every chat request carries an OLLAMA_TIMEOUT_MS deadline instead.
describe('request timeout', () => {
  it('sends an abort signal with every chat request', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = 'vendor/free';
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    await classifyJobPage('https://example.com/1', 'text');
    expect(state.lastChat!.signal).toBeInstanceOf(AbortSignal);
  });

  it('fails open when the provider never sends a response', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = 'vendor/free';
    state.timeoutMs = 30;
    state.chatStall = 'headers';
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
  });

  it('fails open when the response body stalls mid-stream', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = 'vendor/free';
    state.timeoutMs = 30;
    state.chatStall = 'body';
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    expect(await classifyJobPage('https://example.com/1', 'text')).toBeNull();
  });

  it('logs the deadline it blew, not a bare "operation was aborted"', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = 'vendor/free';
    state.timeoutMs = 30;
    state.chatStall = 'headers';
    const { log } = await import('#src/debug.js');
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    await classifyJobPage('https://example.com/1', 'text');
    const messages = vi.mocked(log).mock.calls.map(([m]) => m);
    expect(messages.some((m) => /timed out after \d+s \(model vendor\/free\)/.test(m))).toBe(true);
  });
});

describe('free-model filtering', () => {
  it('excludes non-text-output models (e.g. audio) from the rotation pool', async () => {
    state.localUp = false;
    state.orApiKey = 'sk-live';
    state.orModel = '';
    state.orModelsData = [
      // Audio generator (Lyria-like) — must be filtered out.
      {
        id: 'google/lyria',
        pricing: { prompt: '0', completion: '0' },
        architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
      },
      // Text model — the only usable one.
      {
        id: 'good/text',
        pricing: { prompt: '0', completion: '0' },
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      },
    ];
    const { resolveLlmConn, classifyJobPage } = await import('#src/ollama.js');
    await resolveLlmConn();
    await classifyJobPage('https://example.com/1', 'text');
    expect(state.lastChat!.body.model).toBe('good/text');
  });
});
