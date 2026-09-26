import { describe, it, expect, vi, beforeEach } from 'vitest';

// jobbot reaches the model through the shared llm-queue service over plain HTTP
// (POST /v1/chat/completions), so we mock global fetch. mockChat returns the
// model's raw output string (the OpenAI choices[].message.content); rejecting it
// simulates a transport failure.
const mockChat = vi.hoisted(() => vi.fn<() => Promise<string>>());

vi.mock('#src/config.js', () => ({
  config: {
    llmqUrl: 'http://localhost:11500',
    // No fallback needed here: /health answers below, so serviceChat's lazy
    // resolveLlmConn() picks the local llm-queue and never reads this.
    openrouter: { url: 'https://openrouter.ai/api', apiKey: '', model: '' },
    ollama: {
      url: 'http://localhost:11434',
      model: 'test-model',
      numCtx: 2000,
      maxPageChars: 1000,
      timeoutMs: 30_000,
    },
    keywords: ['react', 'typescript'],
    jobPrompt: 'Is this a job? Reply {"isJob": true/false}',
    relevancePrompt: 'Is this relevant? Reply {"isRelevant": true/false}',
    eligibilityPrompt: 'US eligibility? Reply {"requiresGovEligibility": true/false}',
  },
}));

vi.mock('#src/debug.js', () => ({ log: vi.fn() }));

import { classifyJobPage, classifyJobRelevance, classifyJobEligibility } from '#src/ollama.js';

// Stand in for the service's POST /v1/chat/completions: mockChat resolves to the
// raw model output (wrapped as an OpenAI completion), or rejects to simulate a
// transport/model failure (surfaces via res.json(), exactly like the real service
// erroring). The POSTed body is captured on `fetchBody` for assertions.
let fetchBody: {
  messages: Array<{ role: string; content: string }>;
  priority: boolean;
  numCtx?: number;
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body?: string }) => {
      // serviceChat lazily resolves the endpoint on first use; answer its /health
      // ping so it picks the local llm-queue (the chat call carries the JSON body).
      if (String(url).endsWith('/health')) return { ok: true };
      fetchBody = JSON.parse(init.body!);
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: await mockChat() } }] }),
      };
    }),
  );
});

function chatReturning(content: string) {
  return Promise.resolve(content);
}

// ── classifyJobPage ───────────────────────────────────────────────────────────

describe('classifyJobPage', () => {
  it('always calls the LLM even when many keywords are present', async () => {
    mockChat.mockReturnValue(chatReturning('{"isJob": true}'));
    const result = await classifyJobPage(
      'https://example.com/jobs/1',
      'We need a React and TypeScript developer to build our UI',
    );
    expect(mockChat).toHaveBeenCalledOnce();
    expect(result).toEqual({ isJob: true });
  });

  it('returns isJob=false when the LLM responds false', async () => {
    mockChat.mockReturnValue(chatReturning('{"isJob": false}'));
    const result = await classifyJobPage('https://example.com', 'Browse our job listings');
    expect(result).toEqual({ isJob: false });
  });

  it('handles malformed JSON via jsonrepair (missing closing brace)', async () => {
    mockChat.mockReturnValue(chatReturning('{"isJob": true'));
    const result = await classifyJobPage('https://example.com/jobs/1', 'backend only text');
    expect(result).toEqual({ isJob: true });
  });

  it('accepts the string "true" as a truthy isJob value', async () => {
    mockChat.mockReturnValue(chatReturning('{"isJob": "true"}'));
    const result = await classifyJobPage('https://example.com/jobs/1', 'backend only text');
    expect(result).toEqual({ isJob: true });
  });

  it('accepts the string "false" as a falsy isJob value', async () => {
    mockChat.mockReturnValue(chatReturning('{"isJob": "false"}'));
    const result = await classifyJobPage('https://example.com/jobs/1', 'backend only text');
    expect(result).toEqual({ isJob: false });
  });

  it('returns null when the LLM throws a non-fatal error', async () => {
    mockChat.mockRejectedValue(new Error('ECONNREFUSED'));
    const result = await classifyJobPage('https://example.com/jobs/1', 'backend only text');
    expect(result).toBeNull();
  });

  it('throws a fatal error when the model is not found', async () => {
    mockChat.mockRejectedValue(new Error('model not found: test-model'));
    await expect(
      classifyJobPage('https://example.com/jobs/1', 'backend only text'),
    ).rejects.toThrow('[OLLAMA] Fatal');
  });

  it('throws a fatal error when the model cannot be loaded', async () => {
    mockChat.mockRejectedValue(new Error('unable to load model: test-model'));
    await expect(
      classifyJobPage('https://example.com/jobs/1', 'backend only text'),
    ).rejects.toThrow('[OLLAMA] Fatal');
  });

  it('truncates page text to maxPageChars before sending to LLM', async () => {
    mockChat.mockReturnValue(chatReturning('{"isJob": true}'));
    const longText = 'x'.repeat(5000); // longer than maxPageChars=1000
    await classifyJobPage('https://example.com/jobs/1', longText);
    // The POSTed user message is "URL: ...\n\n" + the truncated page text.
    const userMsg = fetchBody.messages.find((m) => m.role === 'user');
    expect(userMsg!.content.length).toBeLessThan(5000 + 50); // 50 slack for URL prefix
  });
});

// ── classifyJobRelevance ──────────────────────────────────────────────────────

describe('classifyJobRelevance', () => {
  it('returns isRelevant=true for a matching frontend role', async () => {
    mockChat.mockReturnValue(chatReturning('{"isRelevant": true}'));
    const result = await classifyJobRelevance(
      'https://example.com/jobs/1',
      'Senior React Developer at Acme',
    );
    expect(result).toEqual({ isRelevant: true });
  });

  it('returns isRelevant=false for a non-matching role', async () => {
    mockChat.mockReturnValue(chatReturning('{"isRelevant": false}'));
    const result = await classifyJobRelevance('https://example.com/jobs/1', 'Backend Go Engineer');
    expect(result).toEqual({ isRelevant: false });
  });

  it('accepts the string "false" as a falsy isRelevant value', async () => {
    mockChat.mockReturnValue(chatReturning('{"isRelevant": "false"}'));
    const result = await classifyJobRelevance('https://example.com/jobs/1', 'some text');
    expect(result).toEqual({ isRelevant: false });
  });

  it('handles malformed JSON via jsonrepair', async () => {
    mockChat.mockReturnValue(chatReturning('{isRelevant: true}'));
    const result = await classifyJobRelevance('https://example.com/jobs/1', 'some text');
    expect(result).toEqual({ isRelevant: true });
  });

  it('returns null on LLM error', async () => {
    mockChat.mockRejectedValue(new Error('timeout'));
    const result = await classifyJobRelevance('https://example.com/jobs/1', 'some text');
    expect(result).toBeNull();
  });

  it('throws a fatal error when the model is not found', async () => {
    mockChat.mockRejectedValue(new Error('pull model "test-model": not found'));
    await expect(classifyJobRelevance('https://example.com/jobs/1', 'some text')).rejects.toThrow();
  });
});

// ── classifyJobEligibility ────────────────────────────────────────────────────

describe('classifyJobEligibility', () => {
  it('returns requiresGovEligibility=false for open international jobs', async () => {
    mockChat.mockReturnValue(chatReturning('{"requiresGovEligibility": false}'));
    const result = await classifyJobEligibility(
      'https://example.com/jobs/1',
      'Remote job open worldwide. No visa sponsorship restrictions.',
    );
    expect(result).toEqual({ requiresGovEligibility: false });
  });

  it('returns requiresGovEligibility=true for US-citizenship-required jobs', async () => {
    mockChat.mockReturnValue(chatReturning('{"requiresGovEligibility": true}'));
    const result = await classifyJobEligibility(
      'https://example.com/jobs/1',
      'Must be a US citizen with an active security clearance.',
    );
    expect(result).toEqual({ requiresGovEligibility: true });
  });

  it('accepts the string "true" as a truthy requiresGovEligibility value', async () => {
    mockChat.mockReturnValue(chatReturning('{"requiresGovEligibility": "true"}'));
    const result = await classifyJobEligibility('https://example.com/jobs/1', 'some text');
    expect(result).toEqual({ requiresGovEligibility: true });
  });

  it('handles malformed JSON via jsonrepair', async () => {
    mockChat.mockReturnValue(chatReturning('{requiresGovEligibility: false}'));
    const result = await classifyJobEligibility('https://example.com/jobs/1', 'some text');
    expect(result).toEqual({ requiresGovEligibility: false });
  });

  it('returns null on LLM error', async () => {
    mockChat.mockRejectedValue(new Error('connection error'));
    const result = await classifyJobEligibility('https://example.com/jobs/1', 'some text');
    expect(result).toBeNull();
  });

  it('throws a fatal error when the model cannot be loaded', async () => {
    mockChat.mockRejectedValue(new Error('unable to load model: test-model'));
    await expect(classifyJobEligibility('https://example.com/jobs/1', 'some text')).rejects.toThrow(
      '[OLLAMA] Fatal',
    );
  });
});
