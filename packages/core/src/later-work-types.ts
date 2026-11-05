import { screenStatedWorkTypes } from './classify.js';
import { getDb } from './db.js';
import { completeJob } from './queue.js';
import { JOB_STATUS, type JobFacts, type JobStatus } from './types.js';

// A pending job's classifier reads the filled facts itself; a dropped one keeps its first verdict.
const RESCREENED: readonly JobStatus[] = [JOB_STATUS.passed, JOB_STATUS.geo];

/**
 * A later reader's work types fill a job that states none, and a settled job meets the free checks
 * that read them again: LinkedIn's guest page shows no workplace type, the signed-in page does.
 */
export function fillWorkTypes(
  jobId: number,
  workTypes: JobFacts['workTypes'],
  now: number,
): JobStatus | null {
  const db = getDb();
  const row = db.prepare('SELECT status, facts FROM jobs WHERE id = ?').get(jobId) as
    | { status: JobStatus; facts: string }
    | undefined;
  if (!row) return null;
  // The worker settles a claimed job from the facts it read; a later reader fills them after.
  if (row.status === JOB_STATUS.processing) return row.status;
  const stored = JSON.parse(row.facts) as JobFacts;
  // The first reader's facts stand: only a stated work type fills, and only where none was.
  if (stored.workTypes?.length || !workTypes?.length) return row.status;
  const facts: JobFacts = { ...stored, workTypes };
  db.prepare('UPDATE jobs SET facts = ? WHERE id = ?').run(JSON.stringify(facts), jobId);
  // The classifier passes a status-only entry unscreened, so a fill does not screen it either.
  if (!RESCREENED.includes(row.status) || stored.skipClassification) return row.status;
  const dropped = screenStatedWorkTypes(facts);
  if (!dropped) return row.status;
  completeJob(jobId, dropped, now);
  return dropped.status;
}
