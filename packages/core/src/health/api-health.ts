import { config } from '../config.js';
import { llmInUse } from '../llm.js';
import { getModelOutage } from '../model-health.js';
import type { ModelOutage } from '../model-health.js';
import { degradedSites } from './site-health.js';
import type { DegradedSite } from './site-health.js';

export interface ApiHealth {
  ok: true;
  degraded: DegradedSite[];
  threshold: number;
  /** The job list's default window, in days; 0 means no window. */
  maxAgeDays: number;
  modelOutage: ModelOutage | null;
  /** The model is in use and no key is stored: the dashboard opens the setup wizard on it. */
  needsSetup: boolean;
}

/** What `GET /api/health` answers: `pnpm start` probes it and the fetcher checks it first. */
export function readHealth(): ApiHealth {
  return {
    ok: true,
    degraded: degradedSites(),
    threshold: config.siteHealthZeroRuns,
    maxAgeDays: config.maxAgeDays,
    modelOutage: getModelOutage(),
    needsSetup: llmInUse() && !config.openrouter.apiKey,
  };
}
