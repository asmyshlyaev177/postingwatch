import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('#src/llm.js', () => ({ llmInUse: vi.fn(() => false) }));
vi.mock('#src/health/site-health.js', () => ({
  degradedSites: () => [{ site: 'a.example', zeroRuns: 3, reason: 'empty-page' }],
}));

import { config } from '#src/config.js';
import { readHealth } from '#src/health/api-health.js';
import { llmInUse } from '#src/llm.js';
import { clearModelOutage, noteModelError, noteUnansweredJob } from '#src/model-health.js';

const storedKey = config.openrouter.apiKey;

afterEach(() => {
  config.openrouter.apiKey = storedKey;
  vi.mocked(llmInUse).mockReturnValue(false);
  clearModelOutage();
});

describe('readHealth', () => {
  it('answers ok with the degraded sites and the list window', () => {
    expect(readHealth()).toEqual({
      ok: true,
      degraded: [{ site: 'a.example', zeroRuns: 3, reason: 'empty-page' }],
      threshold: config.siteHealthZeroRuns,
      maxAgeDays: config.maxAgeDays,
      modelOutage: null,
      needsSetup: false,
    });
  });

  it('asks for setup only while the model is in use and no key is stored', () => {
    vi.mocked(llmInUse).mockReturnValue(true);
    config.openrouter.apiKey = '';
    expect(readHealth().needsSetup).toBe(true);
    config.openrouter.apiKey = 'sk-or-stored';
    expect(readHealth().needsSetup).toBe(false);
    vi.mocked(llmInUse).mockReturnValue(false);
    config.openrouter.apiKey = '';
    expect(readHealth().needsSetup).toBe(false);
  });

  it('carries the model outage while the model is down', () => {
    noteModelError('timed out');
    [1, 2].forEach((id) => noteUnansweredJob(id, { now: 1_700_000_000_000 }));
    expect(readHealth().modelOutage).toEqual({
      since: 1_700_000_000_000,
      jobs: 2,
      lastError: 'timed out',
    });
  });
});
