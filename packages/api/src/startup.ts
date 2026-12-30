import fs from 'node:fs';
import { spawnNodeChild } from '@postingwatch/core/child-process';
import { config, settingsFile } from '@postingwatch/core/config';
import { closeDb, getDb, vacuumIfDue } from '@postingwatch/core/db';
import type { DiskBytes } from '@postingwatch/core/db';
import { log } from '@postingwatch/core/debug';
import { backfillGhosts, rejudgeGhosts } from '@postingwatch/core/ghost';
import { repoRoot } from '@postingwatch/core/paths';
import { recoverProcessing } from '@postingwatch/core/queue';
import { writeSettings } from '@postingwatch/core/settings';
import { claimStore } from '@postingwatch/core/store-lock';
import { backup } from './housekeeping.js';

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
async function writeSettingsFileIfMissing(): Promise<void> {
  if (fs.existsSync(settingsFile)) return;
  try {
    // Picked once and stored, so a GPU or Podman that goes missing later is reported, not worked
    // around with the desktop's browser, which holds none of the container's logins.
    const { resolveContainerMode } = await import('@postingwatch/fetcher/browser-container-deps');
    const browserContainer = await resolveContainerMode();
    writeSettings({ browserContainer });
    log(
      `[settings] wrote ${settingsFile} with the defaults, BROWSER_CONTAINER ${browserContainer}`,
    );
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

// The daily pass hands free pages back already; the rebuild only packs half-empty pages, and it held
// every start for ~20 s on a 740 MB store.
const VACUUM_EVERY_DAYS = 3;

/** `postingwatch upkeep`, the API's child at start: the vacuum and the day's backup, each when due.
 *  A lock another process holds, or a full disk, is logged and must not stop the API starting. */
export async function upkeepStore(): Promise<void> {
  try {
    const vacuumed = vacuumIfDue(VACUUM_EVERY_DAYS * 86_400_000);
    if (!vacuumed) log(`[db] vacuum not due: the last ran within ${VACUUM_EVERY_DAYS} days`);
    else log(`[db] vacuumed: ${describeDisk(vacuumed.before)} → ${describeDisk(vacuumed.after)}`);
  } catch (err) {
    log(`[db] vacuum failed: ${describeError(err)}`, 'error');
  }
  closeDb();
  await backup();
}

// VACUUM and the backup's VACUUM INTO each block the thread running them (~20 s on a 740 MB store);
// in a child, the API's own thread stays free to serve the dashboard meanwhile.
async function upkeepInChild(signal: AbortSignal): Promise<void> {
  const child = spawnNodeChild({
    command: 'upkeep',
    cwd: repoRoot,
    onLine: (line, stream) => log(line, stream === 'stderr' ? 'error' : 'log'),
  });
  const stop = (): void => {
    try {
      void child.kill();
    } catch {
      // It exited between its last line and the abort: nothing is left to stop.
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  const end = await child.closed;
  signal.removeEventListener('abort', stop);
  if (signal.aborted) return;
  if (end.error) log(`[api] the store's upkeep did not start: ${end.error.message}`, 'error');
  else if (end.code !== 0)
    log(`[api] the store's upkeep ended with ${end.code ?? end.signal}`, 'error');
}

/** Before the server listens, in this order: both are quick, and a refused API must touch nothing. */
export async function prepareStore(): Promise<void> {
  claimStoreOrExit();
  await writeSettingsFileIfMissing();
}

/** After the server listens: the upkeep, then the recovery once the child has let go of the store. */
export async function finishStartup(signal: AbortSignal): Promise<void> {
  await upkeepInChild(signal);
  if (!signal.aborted) recoverStore();
}
