import { describe, it, expect, afterEach } from 'vitest';
import { config } from '@postingwatch/core/config';
import { humanPause } from '#src/handlers/pace.js';
import type { ExtractContext } from '#src/handlers/types.js';

const scale = config.searchPaceScale;
afterEach(() => {
  config.searchPaceScale = scale;
});

const sleeps: number[] = [];
const ctx = { sleep: async (ms: number) => void sleeps.push(ms) } as unknown as ExtractContext;

describe('humanPause', () => {
  it('jitters around the base within the spread', async () => {
    config.searchPaceScale = 1;
    for (let i = 0; i < 50; i++) await humanPause(ctx, 1000, 0.4);
    expect(Math.min(...sleeps)).toBeGreaterThanOrEqual(600);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(1400);
  });

  it('scales the pause by SEARCH_PACE_SCALE, so a test suite can run the sweep at speed', async () => {
    config.searchPaceScale = 0.05;
    sleeps.length = 0;
    for (let i = 0; i < 20; i++) await humanPause(ctx, 2500, 0.5);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(188);
    expect(Math.min(...sleeps)).toBeGreaterThanOrEqual(62);
  });
});
