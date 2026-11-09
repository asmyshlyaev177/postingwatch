import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchJobs, type Job } from '../api';
import { checkJob } from '../lib/extension-bridge';
import { LINKEDIN_OUTCOMES, type CheckOutcome } from '@postingwatch/core/extension-bridge';
import { linkedInPostingOf } from '@postingwatch/core/url';
import { isJobRead, markJobRead } from './useReadIds';

// The tabs load on the reader's own signed-in account, and a burst of loads is what LinkedIn's
// automation checks look for; the fetcher's second look paces 2-3 s for the same reason.
const LINKEDIN_PAUSE_MS = { min: 2_000, max: 3_000 };
// The API's maximum, so a long unread list costs the fewest requests.
const PAGE_SIZE = 200;
// Past this many background tabs at once the browser bogs down, so the reader confirms first.
const CONFIRM_ABOVE = 20;
// Failures in a row mean the extension or the API is gone, and every further row would fail the same way.
const MAX_FAILURES_IN_A_ROW = 3;

export type Outcome = CheckOutcome['outcome'];

export interface CheckProgress {
  total: number;
  counts: Readonly<Record<Outcome, number>>;
  lastError: string | null;
}

export type CheckRun =
  | { phase: 'idle' }
  | { phase: 'listing' }
  | { phase: 'confirming'; rows: readonly Job[] }
  | ({ phase: 'running' } & CheckProgress)
  | ({ phase: 'finished'; isStopped: boolean } & CheckProgress)
  | { phase: 'error'; message: string };

const NO_OUTCOMES: Record<Outcome, number> = {
  kept: 0,
  closed: 0,
  unread: 0,
  opened: 0,
  skipped: 0,
  failed: 0,
};

/** The rows handled so far, whatever became of each. */
export const doneOf = ({ counts }: CheckProgress): number =>
  Object.values(counts).reduce((sum, count) => sum + count, 0);

/** Every Sent row of the window not read in this browser, newest first. */
async function fetchUnreadSent(days: number | undefined): Promise<Job[]> {
  const rows: Job[] = [];
  let before: number | undefined;
  do {
    const page = await fetchJobs({ status: ['passed'], q: '', days, limit: PAGE_SIZE, before });
    rows.push(...page.items.filter((job) => !isJobRead(job.id)));
    before = page.next ?? undefined;
  } while (before !== undefined);
  return rows;
}

const tally = (progress: CheckProgress, result: CheckOutcome): CheckProgress => ({
  ...progress,
  counts: { ...progress.counts, [result.outcome]: progress.counts[result.outcome] + 1 },
  lastError: result.outcome === 'failed' ? result.error : progress.lastError,
});

// By outcome, not by the row's site: the extension decides what a LinkedIn check is.
const pauseAfter = (outcome: Outcome | undefined): number =>
  outcome && LINKEDIN_OUTCOMES.has(outcome)
    ? LINKEDIN_PAUSE_MS.min + Math.random() * (LINKEDIN_PAUSE_MS.max - LINKEDIN_PAUSE_MS.min)
    : 0;

/** Resolves after `ms`, or at once when the run is or gets stopped. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** One row: skipped when read meanwhile, else checked, and marked read once its tab opened. */
async function checkRow(job: Job): Promise<CheckOutcome> {
  if (isJobRead(job.id)) return { outcome: 'skipped' };
  const result = await checkJob(job.id);
  // A failed or skipped check opened no tab, so the reader has not seen the row.
  if (result.outcome !== 'failed' && result.outcome !== 'skipped') markJobRead(job.id);
  return result;
}

const isLinkedInCheck = (job: Job): boolean => linkedInPostingOf(job) !== null;

/**
 * Checks the LinkedIn rows one at a time beside the other boards' rows, each lane newest first,
 * so a LinkedIn check and its pause hold back no other board. Stop or the failure limit aborts `stopper`.
 */
async function checkEach(
  rows: readonly Job[],
  stopper: AbortController,
  onProgress: (progress: CheckProgress) => void,
): Promise<CheckProgress & { isStopped: boolean }> {
  let progress: CheckProgress = { total: rows.length, counts: NO_OUTCOMES, lastError: null };
  // Counted across both lanes in the order results arrive: a gone extension fails them all.
  let failuresInARow = 0;

  const checkLane = async (lane: readonly Job[]) => {
    let previous: Outcome | undefined;
    for (const job of lane) {
      await pause(pauseAfter(previous), stopper.signal);
      if (stopper.signal.aborted) return;
      const result = await checkRow(job);
      progress = tally(progress, result);
      failuresInARow = result.outcome === 'failed' ? failuresInARow + 1 : 0;
      if (failuresInARow >= MAX_FAILURES_IN_A_ROW) stopper.abort();
      // The last row's report would read "Checking 6 of 5" until the summary replaces it.
      if (doneOf(progress) < progress.total) onProgress(progress);
      previous = result.outcome;
    }
  };

  onProgress(progress);
  await Promise.all([
    checkLane(rows.filter(isLinkedInCheck)),
    checkLane(rows.filter((job) => !isLinkedInCheck(job))),
  ]);
  return { ...progress, isStopped: doneOf(progress) < progress.total };
}

/** Opens every unread Sent row in an extension tab; Stop ends once the rows in flight answer. */
export function useCheckNew(days: number | undefined) {
  const [run, setRun] = useState<CheckRun>({ phase: 'idle' });
  const stopper = useRef<AbortController | null>(null);

  useEffect(() => () => stopper.current?.abort(), []);

  const checkRows = useCallback(async (rows: readonly Job[], controller: AbortController) => {
    const onProgress = (progress: CheckProgress) => setRun({ phase: 'running', ...progress });
    setRun({ phase: 'finished', ...(await checkEach(rows, controller, onProgress)) });
  }, []);

  const start = useCallback(async () => {
    const controller = new AbortController();
    stopper.current = controller;
    setRun({ phase: 'listing' });
    try {
      const rows = await fetchUnreadSent(days);
      if (rows.length > CONFIRM_ABOVE) setRun({ phase: 'confirming', rows });
      else await checkRows(rows, controller);
    } catch (error) {
      setRun({ phase: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }, [days, checkRows]);

  const confirm = useCallback(() => {
    if (run.phase === 'confirming' && stopper.current) void checkRows(run.rows, stopper.current);
  }, [run, checkRows]);

  const cancel = useCallback(() => setRun({ phase: 'idle' }), []);
  const stop = useCallback(() => stopper.current?.abort(), []);
  return { run, start, confirm, cancel, stop };
}
