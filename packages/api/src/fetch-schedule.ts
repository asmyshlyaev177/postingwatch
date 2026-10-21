import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import type { FetchSchedule } from './contract.js';
import { logToRun, type RunResult } from './fetch-run.js';

/** The API is the long-lived process, so it owns the timer, as it owns the run (fetch-run.ts). */

const SKIPPED = '[schedule] skipped: a run is in flight';

let timer: NodeJS.Timeout | null = null;
let nextRunAt: number | null = null;
/** What was last armed, so a read reports the timer rather than a settings file edited since. */
let armed: Omit<FetchSchedule, 'nextRunAt'> | null = null;

function tick(start: () => RunResult, everyMinutes: number): void {
  // Skipped rather than queued: a queued run would fetch the same boards again straight after.
  if (!start().ok) {
    log(SKIPPED);
    logToRun(SKIPPED);
    return;
  }
  logToRun(`[schedule] started by the schedule (every ${everyMinutes} min)`);
  log(`[schedule] started a fetch run (every ${everyMinutes} min)`);
}

function scheduleTick(start: () => RunResult, everyMinutes: number): void {
  const everyMs = everyMinutes * 60_000;
  nextRunAt = Date.now() + everyMs;
  // The next tick is set before the run starts, so the count does not drift by a run's start-up.
  // Unref'd, as the housekeeping timer is: the server is what keeps the API alive.
  timer = setTimeout(() => {
    scheduleTick(start, everyMinutes);
    tick(start, everyMinutes);
  }, everyMs).unref();
}

export function stopFetchSchedule(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  nextRunAt = null;
}

/** (Re)arms from `config.fetchSchedule`, counting from now; `start` is the Run button's. */
export function armFetchSchedule(start: () => RunResult): FetchSchedule {
  stopFetchSchedule();
  const { everyMinutes, enabled } = config.fetchSchedule;
  armed = { everyMinutes, enabled };
  if (enabled) scheduleTick(start, everyMinutes);
  return readFetchSchedule();
}

export function readFetchSchedule(): FetchSchedule {
  return { ...(armed ?? config.fetchSchedule), nextRunAt };
}
