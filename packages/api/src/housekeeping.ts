import path from 'node:path';
import { backupIfDue } from '@postingwatch/core/backup';
import { config } from '@postingwatch/core/config';
import { dbPath, reclaimFreePages } from '@postingwatch/core/db';
import { log } from '@postingwatch/core/debug';
import { pruneUrls } from '@postingwatch/core/urls';

// The API is the one long-lived process, so it is the scheduler: the archive
// stays a day old at most, whatever the fetch cadence.
const HOUSEKEEPING_MS = 24 * 3_600_000;

/** A snapshot when the newest archive is a day old. The API's upkeep child takes the start's, so the
 *  pass at start finds it done: its `VACUUM INTO` blocks the thread for as long as the vacuum. */
export async function backup(): Promise<void> {
  try {
    const archive = await backupIfDue({
      source: dbPath(),
      dir: path.join(config.dataDir, 'backups'),
      maxAgeMs: HOUSEKEEPING_MS,
    });
    if (!archive) return;
    const { jobs, urls } = archive.inspection;
    log(
      `[backup] ${path.basename(archive.archive)}: ${jobs} jobs / ${urls} urls, ${archive.kept} kept`,
    );
  } catch (err) {
    log(`[backup] failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

async function housekeeping(): Promise<void> {
  pruneUrls();
  const pages = reclaimFreePages();
  if (pages > 0) log(`[db] handed ${pages} free page(s) back`);
  await backup();
}

/** Runs the housekeeping now and every day after; the timer is what `shutdown` clears. */
export function scheduleHousekeeping(): NodeJS.Timeout {
  void housekeeping();
  return setInterval(() => void housekeeping(), HOUSEKEEPING_MS).unref();
}
