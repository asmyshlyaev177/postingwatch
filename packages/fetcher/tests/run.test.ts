import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('#src/client.js', () => ({
  checkApi: vi.fn().mockResolvedValue(undefined),
  setFetchState: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('#src/sites.js', () => ({
  loadSiteConfigs: vi.fn(() => [{ name: 'board', url: 'https://board.test/jobs' }]),
}));
vi.mock('#src/scraper.js', () => ({ runAllSites: vi.fn().mockResolvedValue([]) }));
vi.mock('#src/recheck.js', () => ({ recheckClosures: vi.fn().mockResolvedValue(undefined) }));
vi.mock('#src/site-health.js', () => ({ recordRun: vi.fn() }));
vi.mock('@postingwatch/core/debug', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  startRun: vi.fn(() => 'run-1'),
}));

import { RUN_STARTED_AT_ENV } from '@postingwatch/api/contract';
import * as api from '#src/client.js';
import { runOnce } from '#src/run.js';

const setFetchState = vi.mocked(api.setFetchState);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

// The API lets a model outage go only for a run launched after it began, which it reads off the
// run's reports: the run the outage stopped reports itself active too.
describe('the run declaring itself to the API', () => {
  it('names the launch time the API that spawned it handed it', async () => {
    vi.stubEnv(RUN_STARTED_AT_ENV, '1790000000000');
    await runOnce();

    expect(setFetchState).toHaveBeenNthCalledWith(1, true, 1790000000000, []);
  });

  it('names its own process start when a terminal launched it', async () => {
    vi.stubEnv(RUN_STARTED_AT_ENV, '');
    await runOnce();

    expect(setFetchState).toHaveBeenNthCalledWith(1, true, Math.round(performance.timeOrigin), []);
  });
});
