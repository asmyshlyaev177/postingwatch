import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const LOCK_FILE = 'api.lock';
/** The lock cannot be read while it is held, so the holder leaves its pid beside it. */
const PID_FILE = 'api.pid';

/** Kept referenced for the life of the process: the lock goes with the connection. */
let held: Database.Database | null = null;

export type StoreClaim = { ok: true } | { ok: false; holderPid: number | null };

/**
 * One API per store, or a second re-queues the first one's jobs in flight (./CLAUDE.md). An OS
 * file lock, through SQLite's exclusive mode: the OS lets go of it however the process ends.
 */
export function claimStore(dataDir: string): StoreClaim {
  fs.mkdirSync(dataDir, { recursive: true });
  const lock = new Database(path.join(dataDir, LOCK_FILE), { timeout: 0 });
  try {
    lock.pragma('locking_mode = EXCLUSIVE');
    // The first write takes the exclusive lock, and exclusive mode never hands it back.
    lock.exec('CREATE TABLE IF NOT EXISTS holder (pid INTEGER); DELETE FROM holder;');
    lock.prepare('INSERT INTO holder VALUES (?)').run(process.pid);
  } catch (err) {
    lock.close();
    if ((err as { code?: string }).code !== 'SQLITE_BUSY') throw err;
    return { ok: false, holderPid: readHolderPid(dataDir) };
  }
  held = lock;
  fs.writeFileSync(path.join(dataDir, PID_FILE), String(process.pid));
  return { ok: true };
}

/** Lets go of the store, as the end of the process would. */
export function releaseStore(): void {
  held?.close();
  held = null;
}

function readHolderPid(dataDir: string): number | null {
  try {
    const pid = Number(fs.readFileSync(path.join(dataDir, PID_FILE), 'utf8'));
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}
