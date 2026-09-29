/**
 * Whether the model is answering, judged across jobs rather than calls: one
 * posting it cannot finish fails alone, a model that is down fails every job.
 * In memory: one API process classifies a store, and claimStore turns a second one away.
 */

// Each job has had all its tries, so two in a row is the model rather than the postings;
// waiting for a third only keeps the run fetching into a dead queue (Alex's call, 2026-09-28).
const DOWN_AFTER_JOBS = 2;
/** An error body can be a whole HTML page; the dashboard shows its start. */
export const MAX_ERROR_CHARS = 300;

/** Why the model layer had no answer. */
export interface ModelFailure {
  message: string;
  /** The provider turned the model or the key down, and will again on every call. */
  isRefused: boolean;
}

export interface ModelOutage {
  since: number;
  /** Jobs in a row that got no answer, each after all its tries. */
  jobs: number;
  /** The last failure the model layer reported, if it reported one. */
  lastError: string | null;
}

let streak: number[] = [];
let lastFailure: ModelFailure | null = null;
let outage: ModelOutage | null = null;

/** The model gave a usable answer, so whatever failed before was that job's own. */
export function noteModelAnswered(): void {
  streak = [];
}

export function noteModelError(message: string, isRefused = false): void {
  lastFailure = { message: message.slice(0, MAX_ERROR_CHARS), isRefused };
}

export function getLastModelError(): ModelFailure | null {
  return lastFailure;
}

/**
 * A job left unanswered after all its tries. The DOWN_AFTER_JOBS-th in a row marks the model
 * down, and so does a refusal at once; the streak's job ids come back for the queue to hold.
 */
export function noteUnansweredJob(
  id: number,
  { isRefused = false, now = Date.now() }: { isRefused?: boolean; now?: number } = {},
): { outage: ModelOutage; held: number[] } | null {
  streak = [...streak, id];
  if (!isRefused && streak.length < DOWN_AFTER_JOBS) return null;
  outage = { since: now, jobs: streak.length, lastError: lastFailure?.message ?? null };
  const held = streak;
  streak = [];
  return { outage, held };
}

export function getModelOutage(): ModelOutage | null {
  return outage;
}

/**
 * A fetch run launched after the outage began is the go-ahead to try the model again; false
 * when nothing was cleared. Left out, the launch reads as now.
 */
export function clearModelOutage(runStartedAt?: number): boolean {
  // The run the outage stopped reports itself active too, and in 1 e2e run of 4 on 2026-09-29
  // its report came after the refusal: the posting was asked again, the run stopped twice.
  if (outage && runStartedAt !== undefined && runStartedAt <= outage.since) return false;
  const wasDown = outage !== null;
  outage = null;
  streak = [];
  lastFailure = null;
  return wasDown;
}
