import { config } from '@postingwatch/core/config';
import type { ExtractContext } from './types.js';

/** Jitters timings so a sweep's cadence isn't a metronome. */
export function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/** Sleep a jittered duration around `baseMs` (±`spread` fraction), scaled by SEARCH_PACE_SCALE. */
export function humanPause(ctx: ExtractContext, baseMs: number, spread = 0.4): Promise<void> {
  return ctx.sleep(Math.round(baseMs * config.searchPaceScale * rand(1 - spread, 1 + spread)));
}
