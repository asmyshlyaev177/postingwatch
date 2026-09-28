import { classifyJob, NO_MODEL_ANSWER, NoModelAnswerError } from './classify.js';
import { config } from './config.js';
import { getDb } from './db.js';
import { withSite } from './debug.js';
import { mergeGhost } from './ghost.js';
import { getJob } from './jobs.js';
import * as fmt from './log-formats.js';
import { getModelOutage, noteUnansweredJob, type ModelOutage } from './model-health.js';
import { llmInUse, resolveLlmConn } from './ollama.js';
import { sendEntryTelegram } from './notifier.js';
import { moveUrls } from './urls.js';
import { jobIdKey } from './url.js';
import { JOB_STATUS, type ClassifyOutcome, type JobFacts, type SettledOutcome } from './types.js';
import type { JobRow } from './jobs.js';

/** The oldest pending job, moved to processing in one statement so parallel workers never share one. */
export function claimNextJob(): JobRow | null {
  const row = getDb()
    .prepare(
      `UPDATE jobs SET status = ? WHERE id = (
         SELECT id FROM jobs WHERE status = ? ORDER BY id LIMIT 1
       ) RETURNING *`,
    )
    .get(JOB_STATUS.processing, JOB_STATUS.pending) as JobRow | undefined;
  return row ?? null;
}

/** Jobs a previous process was classifying when it died go back to the queue. */
export function recoverProcessing(): number {
  return getDb()
    .prepare('UPDATE jobs SET status = ? WHERE status = ?')
    .run(JOB_STATUS.pending, JOB_STATUS.processing).changes;
}

/** Back to pending with no verdict: a job held for the model may have just been marked failed. */
function requeueJob(id: number): void {
  getDb()
    .prepare('UPDATE jobs SET status = ?, reason = NULL, classified_at = NULL WHERE id = ?')
    .run(JOB_STATUS.pending, id);
}

export function queueCounts(): { pending: number; processing: number } {
  const count = (status: string): number =>
    (
      getDb().prepare('SELECT COUNT(*) AS n FROM jobs WHERE status = ?').get(status) as {
        n: number;
      }
    ).n;
  return { pending: count(JOB_STATUS.pending), processing: count(JOB_STATUS.processing) };
}

/** Record the verdict. A field the classifier did not settle keeps its submitted value. */
export function completeJob(id: number, outcome: SettledOutcome, now = Date.now()): void {
  getDb()
    .prepare(
      `UPDATE jobs SET status = ?, reason = ?, title = COALESCE(?, title),
         company = COALESCE(?, company), posted = COALESCE(?, posted), locations = ?,
         classified_at = ? WHERE id = ?`,
    )
    .run(
      outcome.status,
      outcome.reason ?? null,
      outcome.title ?? null,
      outcome.company ?? null,
      outcome.posted ?? null,
      outcome.locations ? JSON.stringify(outcome.locations) : null,
      now,
      id,
    );
}

/** The job is another address of `into`: its URLs and ghost signals move over, its row goes. */
export function mergeJob(id: number, into: number): void {
  const db = getDb();
  db.transaction(() => {
    mergeGhost(id, into);
    moveUrls(id, into);
    db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
  })();
}

export function failJob(id: number, error: string, now = Date.now()): void {
  getDb()
    .prepare('UPDATE jobs SET status = ?, reason = ?, classified_at = ? WHERE id = ?')
    .run(JOB_STATUS.failed, error, now, id);
}

export interface WorkerOptions {
  concurrency?: number;
  /** After a job settles (any outcome), for change notifications and the digest. */
  onSettled?: (job: JobRow, outcome: ClassifyOutcome | null) => void;
  /** How long an idle worker sleeps before re-checking the queue without a kick. */
  idlePollMs?: number;
  /** How long to wait before trying again when no LLM endpoint answers, or the model did not. */
  llmRetryMs?: number;
  /** The model left jobs in a row unanswered: `held` are queued again, and the queue waits for a fetch run. */
  onModelDown?: (outage: ModelOutage, held: number[]) => void;
}

export interface Worker {
  /** Wake idle workers: a job was just queued. */
  kick: () => void;
  stop: () => Promise<void>;
}

function settle(job: JobRow, outcome: ClassifyOutcome): void {
  if (outcome.status === 'duplicate') {
    mergeJob(job.id, outcome.duplicateOf);
    return;
  }
  completeJob(job.id, outcome);
}

function streamEntry(job: JobRow, outcome: SettledOutcome): Promise<void> {
  return sendEntryTelegram(
    {
      id: jobIdKey(job.url) ?? job.url,
      url: job.url,
      title: outcome.title,
      company: outcome.company,
      posted: outcome.posted,
    },
    job.site,
  ).catch((err: unknown) => fmt.scraperWarnOnEntryFailed.log({ err }));
}

// Timeouts come in provider stalls of a few minutes (7 of 18 on 2026-09-28 fell in
// 09:09-09:13); three 120 s tries outlast one, and a posting never answered still ends.
const MAX_UNANSWERED_TRIES = 3;

async function processJob(job: JobRow): Promise<ClassifyOutcome | NoModelAnswerError | null> {
  const facts = JSON.parse(job.facts) as JobFacts;
  try {
    const outcome = await withSite(job.site, () => classifyJob(job, facts));
    settle(job, outcome);
    // Read back, not taken from the outcome: under GHOST_AS_DROPPED a ghost reads as dropped.
    const shown = getJob(job.id)?.status;
    if (
      outcome.status === 'passed' &&
      shown === JOB_STATUS.passed &&
      config.telegram.streamEntries
    ) {
      await streamEntry(job, outcome);
    }
    return outcome;
  } catch (err) {
    // Not a verdict: the worker chooses between another try, a failure and a hold.
    if (err instanceof NoModelAnswerError) return err;
    const message = err instanceof Error ? err.message : String(err);
    failJob(job.id, message);
    fmt.queueJobFailed.log({ url: job.url, error: message });
    return null;
  }
}

/** Sleeps that end at their time or when woken: every one by `wakeAll`, the kickable ones by `kick`. */
function createAlarm() {
  const sleepers = new Map<() => void, boolean>();
  const sleep = (ms: number, { isKickable }: { isKickable: boolean }) =>
    new Promise<void>((resolve) => {
      const wake = () => {
        sleepers.delete(wake);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      sleepers.set(wake, isKickable);
    });
  const wakeWhere = (isWoken: (isKickable: boolean) => boolean) => {
    for (const [wake, isKickable] of [...sleepers]) if (isWoken(isKickable)) wake();
  };
  return {
    sleep,
    kick: () => wakeWhere((isKickable) => isKickable),
    wakeAll: () => wakeWhere(() => true),
  };
}

/** One probe shared by every loop, re-run only after it failed. */
function createLlmProbe(): () => Promise<void> {
  let probe: Promise<void> | null = null;
  return () => {
    if (!llmInUse()) return Promise.resolve();
    probe ??= resolveLlmConn().then(
      () => undefined,
      (err: unknown) => {
        probe = null;
        throw err;
      },
    );
    return probe;
  };
}

/** What becomes of a job the model gave no answer, once the try is over. */
function createUnansweredHandler(opts: WorkerOptions, retryMs: number) {
  /** The model is down: its unanswered jobs wait in the queue, and the API stops the fetch run. */
  const holdForModel = (outage: ModelOutage, held: number[]): void => {
    for (const id of held) requeueJob(id);
    fmt.queueModelDown.log({ jobs: outage.jobs, error: outage.lastError ?? 'none reported' });
    opts.onModelDown?.(outage, held);
  };

  const failUnanswered = (job: JobRow, tries: number, why: string): void => {
    failJob(job.id, NO_MODEL_ANSWER);
    fmt.queueJobFailed.log({
      url: job.url,
      error: `${NO_MODEL_ANSWER} after ${tries} tries: ${why}`,
    });
    opts.onSettled?.(job, null);
  };

  /** True to try the job again after the wait; otherwise it is requeued, held or failed. */
  return (job: JobRow, err: NoModelAnswerError, tries: number): boolean => {
    // While the model is down a job waits for the next fetch run without spending its tries.
    if (getModelOutage()) {
      requeueJob(job.id);
      return false;
    }
    const why = err.failure?.message ?? 'no error reported';
    // A refusal is the same answer every time: no more tries, and no second job to wait for.
    const isRefused = err.failure?.isRefused ?? false;
    if (!isRefused && tries < MAX_UNANSWERED_TRIES) {
      fmt.queueNoModelAnswer.log({
        url: job.url,
        tries,
        maxTries: MAX_UNANSWERED_TRIES,
        waitS: Math.round(retryMs / 1000),
        error: why,
      });
      return true;
    }
    const down = noteUnansweredJob(job.id, { isRefused });
    if (down) holdForModel(down.outage, down.held);
    else failUnanswered(job, tries, why);
    return false;
  };
}

/**
 * Drain the queue with `concurrency` loops. A job the model cannot answer is tried again,
 * and the queue holds while the model is down, so no job passes with every gate open.
 */
export function startWorker(opts: WorkerOptions = {}): Worker {
  const concurrency = opts.concurrency ?? config.classifyWorkers;
  const idlePollMs = opts.idlePollMs ?? 10_000;
  const llmRetryMs = opts.llmRetryMs ?? config.llmRetryMs;
  const alarm = createAlarm();
  const ensureLlm = createLlmProbe();
  const handleUnanswered = createUnansweredHandler(opts, llmRetryMs);
  let stopped = false;
  // A sleep begun after stop() woke everyone would hold it up for the whole wait.
  const pause = (ms: number, isKickable: boolean): Promise<void> =>
    stopped ? Promise.resolve() : alarm.sleep(ms, { isKickable });

  /** One claimed job through the model, as many tries as it gets. */
  const work = async (job: JobRow): Promise<void> => {
    for (let tries = 1; ; tries++) {
      const outcome = await processJob(job);
      if (!(outcome instanceof NoModelAnswerError)) {
        opts.onSettled?.(job, outcome);
        return;
      }
      if (!handleUnanswered(job, outcome, tries)) return;
      // The job stays claimed through its wait, so no other loop takes it and no kick ends it.
      await pause(llmRetryMs, false);
      if (stopped || getModelOutage()) {
        requeueJob(job.id);
        return;
      }
    }
  };

  const loop = async () => {
    while (!stopped) {
      // Held while the model is down, until a fetch run clears it.
      const job = getModelOutage() ? null : claimNextJob();
      if (!job) {
        await pause(idlePollMs, true);
        continue;
      }
      try {
        await ensureLlm();
      } catch (err) {
        requeueJob(job.id);
        fmt.queueLlmUnavailable.log({ error: err instanceof Error ? err.message : String(err) });
        await pause(llmRetryMs, true);
        continue;
      }
      await work(job);
    }
  };
  const loops = Array.from({ length: concurrency }, loop);

  return {
    kick: alarm.kick,
    stop: async () => {
      stopped = true;
      alarm.wakeAll();
      await Promise.all(loops);
    },
  };
}
