import { classifyJob } from './classify.js';
import { config } from './config.js';
import { getDb } from './db.js';
import { withSite } from './debug.js';
import { mergeGhost } from './ghost.js';
import { getJob } from './jobs.js';
import * as fmt from './log-formats.js';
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

function requeueJob(id: number): void {
  getDb().prepare('UPDATE jobs SET status = ? WHERE id = ?').run(JOB_STATUS.pending, id);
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
  /** How long to wait before retrying when no LLM endpoint answers. */
  llmRetryMs?: number;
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

async function processJob(job: JobRow): Promise<ClassifyOutcome | null> {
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
    const message = err instanceof Error ? err.message : String(err);
    failJob(job.id, message);
    fmt.queueJobFailed.log({ url: job.url, error: message });
    return null;
  }
}

/**
 * Drain the queue with `concurrency` loops. With no LLM reachable a claimed job
 * goes back to pending, so nothing is classified with every gate failing open.
 */
export function startWorker(opts: WorkerOptions = {}): Worker {
  const concurrency = opts.concurrency ?? config.classifyWorkers;
  const idlePollMs = opts.idlePollMs ?? 10_000;
  const llmRetryMs = opts.llmRetryMs ?? 30_000;
  let stopped = false;
  const sleepers = new Set<() => void>();
  const idle = (ms: number) =>
    new Promise<void>((resolve) => {
      const wake = () => {
        sleepers.delete(wake);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      sleepers.add(wake);
    });
  const kick = () => {
    for (const wake of [...sleepers]) wake();
  };

  // One probe shared by every loop, re-run only after it failed.
  let llmProbe: Promise<void> | null = null;
  const ensureLlm = (): Promise<void> => {
    if (!llmInUse()) return Promise.resolve();
    llmProbe ??= resolveLlmConn().then(
      () => undefined,
      (err: unknown) => {
        llmProbe = null;
        throw err;
      },
    );
    return llmProbe;
  };

  const loop = async () => {
    while (!stopped) {
      const job = claimNextJob();
      if (!job) {
        await idle(idlePollMs);
        continue;
      }
      try {
        await ensureLlm();
      } catch (err) {
        requeueJob(job.id);
        fmt.queueLlmUnavailable.log({ error: err instanceof Error ? err.message : String(err) });
        await idle(llmRetryMs);
        continue;
      }
      const outcome = await processJob(job);
      opts.onSettled?.(job, outcome);
    }
  };
  const loops = Array.from({ length: concurrency }, loop);

  return {
    kick,
    stop: async () => {
      stopped = true;
      kick();
      await Promise.all(loops);
    },
  };
}
