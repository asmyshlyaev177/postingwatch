import { config, settingsFile } from '@postingwatch/core/config';
import { getDb, vacuumDb } from '@postingwatch/core/db';
import type { DiskBytes } from '@postingwatch/core/db';
import { log } from '@postingwatch/core/debug';
import { backfillGhosts, rejudgeGhosts } from '@postingwatch/core/ghost';
import { recoverProcessing } from '@postingwatch/core/queue';
import { ensureSettingsFile } from '@postingwatch/core/settings';
import { claimStore } from '@postingwatch/core/store-lock';

const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Before the store is touched: recoverProcessing() would take another API's jobs in flight.
function claimStoreOrExit(): void {
  const claim = claimStore(config.dataDir);
  if (claim.ok) return;
  const holder = claim.holderPid ? ` (pid ${claim.holderPid})` : '';
  log(
    `[api] Another API${holder} is already running on ${config.dataDir}. Stop it first: ` +
      `each API runs a worker, and two would classify the same jobs.`,
    'error',
  );
  process.exit(1);
}

// The defaults apply whether or not the file exists, so failing to write it is no reason to stop.
function writeSettingsFileIfMissing(): void {
  try {
    if (ensureSettingsFile()) log(`[settings] wrote ${settingsFile} with the defaults`);
  } catch (err) {
    log(`[settings] could not write ${settingsFile}: ${describeError(err)}`, 'error');
  }
}

function recoverStore(): void {
  getDb();
  const recovered = recoverProcessing();
  if (recovered > 0)
    log(`[api] re-queued ${recovered} job(s) left mid-classification by the last process`);
  // Rows from before the ghost check; nothing to do once every row has a verdict.
  const backfill = backfillGhosts();
  if (backfill.assessed > 0) {
    log(
      `[ghost] assessed ${backfill.assessed} job(s) on record: ${backfill.ghosts} likely ghost(s)`,
    );
  }
  // A weight lowered since a verdict was stored: the signals stay, the verdict follows the score.
  const rejudged = rejudgeGhosts();
  if (rejudged.cleared > 0)
    log(`[ghost] cleared ${rejudged.cleared} job(s) the weights no longer flag`);
}

const mb = (bytes: number): string => `${(bytes / 1_048_576).toFixed(1)} MB`;
const describeDisk = ({ file, wal }: DiskBytes): string => `${mb(file)} + ${mb(wal)} WAL`;

// Before the worker and the server start, since VACUUM blocks the event loop while it rewrites the
// file. It is upkeep: a lock another process holds, or a full disk, must not stop the API starting.
function vacuumAtStart(): void {
  try {
    const { before, after } = vacuumDb();
    log(`[db] vacuumed: ${describeDisk(before)} → ${describeDisk(after)}`);
  } catch (err) {
    log(`[db] vacuum failed: ${describeError(err)}`, 'error');
  }
}

/** Everything that must happen before the worker and the server start, in this order. */
export function runStartup(): void {
  claimStoreOrExit();
  writeSettingsFileIfMissing();
  recoverStore();
  vacuumAtStart();
}
