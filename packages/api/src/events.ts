import { getJob } from '@postingwatch/core/jobs';
import type { JobRow } from '@postingwatch/core/jobs';
import type { ClassifyOutcome } from '@postingwatch/core/types';
import type { JobEvent } from './contract.js';

/** The job's row as it is now, for the dashboards; nothing for a row pruned or merged since. */
export const upsertEvents = (id: number): JobEvent[] => {
  const job = getJob(id);
  return job ? [{ type: 'upsert', job }] : [];
};

/** What the dashboards learn when a job settles: its row as it is now, or that it merged into another. */
export function settledEvents(job: JobRow, outcome: ClassifyOutcome | null): JobEvent[] {
  if (outcome?.status === 'duplicate') {
    return [{ type: 'remove', id: job.id }, ...upsertEvents(outcome.duplicateOf)];
  }
  // A sibling the job named names it back, so its ghost verdict may have changed too.
  return [job.id, ...(outcome?.siblings ?? [])].flatMap(upsertEvents);
}
