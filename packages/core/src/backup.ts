import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import Database from 'better-sqlite3';

/**
 * `VACUUM INTO`, verify the copy, gzip, verify the source, and only then rotate,
 * so a bad copy or a corrupt source never ages out the archives about to matter.
 */

const ARCHIVE_RE = /^postingwatch-\d{8}-\d{6}\.db\.gz$/;
const DB_PARTS = ['', '-wal', '-shm'] as const;
export const DEFAULT_KEEP = 5;

/** UTC, so lexical order is age order wherever these names are sorted. */
export function stamp(now = Date.now()): string {
  const [date = '', time = ''] = new Date(now).toISOString().split('T');
  return `${date.replace(/-/g, '')}-${time.replace(/:/g, '').slice(0, 6)}`;
}

export interface Counts {
  jobs: number | null;
  urls: number | null;
}

export interface Inspection extends Counts {
  integrity: string;
}

function countRows(db: Database.Database, table: string): number | null {
  try {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  } catch {
    return null;
  }
}

function withReadOnly<T>(file: string, fn: (db: Database.Database) => T): T {
  const db = new Database(file, { readonly: true });
  try {
    db.pragma('busy_timeout = 5000');
    return fn(db);
  } finally {
    db.close();
  }
}

export function counts(file: string): Counts {
  return withReadOnly(file, (db) => ({ jobs: countRows(db, 'jobs'), urls: countRows(db, 'urls') }));
}

/** A file SQLite refuses to read at all reports as its integrity result, never as a throw. */
function integrityOf(db: Database.Database): string {
  try {
    return db.pragma('integrity_check', { simple: true }) as string;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** integrity_check calls an EMPTY database "ok", so the counts prove the tables arrived. */
export function inspectDb(file: string): Inspection {
  return withReadOnly(file, (db) => ({
    integrity: integrityOf(db),
    jobs: countRows(db, 'jobs'),
    urls: countRows(db, 'urls'),
  }));
}

/** A consistent copy of the live file, rebuilt compact, without stopping its writers. */
function snapshotDb(source: string, target: string): void {
  withReadOnly(source, (db) => db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`));
}

/**
 * Rows arrive and go while the copy is taken, so it is held to the smaller of
 * the two source counts around it; short of both is what truncation looks like.
 */
export function shortfall(copy: Inspection, before: Counts, after: Counts): string | null {
  if (copy.integrity !== 'ok') return `integrity_check: ${copy.integrity}`;
  for (const table of ['jobs', 'urls'] as const) {
    const floor = Math.min(before[table] ?? 0, after[table] ?? 0);
    if (copy[table] === null || copy[table] < floor) {
      return `${table}: ${copy[table]} in the copy, ${before[table]} in the source`;
    }
  }
  return null;
}

/** Whole file, then rename, so nothing ever reads a half-written archive. */
async function gzipTo(source: string, target: string): Promise<void> {
  await pipeline(fs.createReadStream(source), createGzip(), fs.createWriteStream(`${target}.part`));
  fs.renameSync(`${target}.part`, target);
}

async function gunzipTo(source: string, target: string): Promise<void> {
  await pipeline(fs.createReadStream(source), createGunzip(), fs.createWriteStream(target));
}

/** Newest first: names embed a UTC stamp, so lexical order is age order. */
export function listArchives(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => ARCHIVE_RE.test(name))
    .sort((a, b) => b.localeCompare(a))
    .map((name) => path.join(dir, name));
}

/** The stamp in an archive's name as a time: the name is the record, a copy's mtime is not. */
function stampMs(file: string): number {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(path.basename(file));
  if (!m) return NaN;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/** Nothing in `dir` stamped within `maxAgeMs` of `now`. */
function isBackupDue(dir: string, maxAgeMs: number, now = Date.now()): boolean {
  const newest = listArchives(dir)[0];
  return newest === undefined || now - stampMs(newest) >= maxAgeMs;
}

export interface BackupOptions {
  source: string;
  dir: string;
  keep?: number;
  now?: number;
}

export interface BackupResult {
  archive: string;
  kept: number;
  inspection: Inspection;
}

function verifiedSnapshot(source: string, snapshot: string): Inspection {
  const before = counts(source);
  snapshotDb(source, snapshot);
  const copy = inspectDb(snapshot);
  const problem = shortfall(copy, before, counts(source));
  if (problem) throw new Error(`snapshot failed verification: ${problem}`);
  return copy;
}

/** The order is load-bearing: the rotation runs only after the copy is verified and the source checked. */
export async function backupDb(options: BackupOptions): Promise<BackupResult> {
  const { source, dir, keep = DEFAULT_KEEP, now = Date.now() } = options;
  fs.mkdirSync(dir, { recursive: true });
  const snapshot = path.join(dir, `postingwatch-${stamp(now)}.db`);
  try {
    const inspection = verifiedSnapshot(source, snapshot);
    await gzipTo(snapshot, `${snapshot}.gz`);
    const live = inspectDb(source).integrity;
    if (live !== 'ok') {
      throw new Error(
        `the LIVE database failed integrity_check (${live}); ${snapshot}.gz is kept and nothing was pruned`,
      );
    }
    for (const old of listArchives(dir).slice(keep)) fs.rmSync(old, { force: true });
    return { archive: `${snapshot}.gz`, kept: listArchives(dir).length, inspection };
  } finally {
    fs.rmSync(snapshot, { force: true });
    fs.rmSync(`${snapshot}.gz.part`, { force: true });
  }
}

/** A backup when the newest archive is older than `maxAgeMs`; null when one is recent enough. */
export async function backupIfDue(
  options: BackupOptions & { maxAgeMs: number },
): Promise<BackupResult | null> {
  if (!isBackupDue(options.dir, options.maxAgeMs, options.now)) return null;
  return backupDb(options);
}

export interface RestoreOptions {
  archive: string;
  target: string;
  now?: number;
}

/** -wal/-shm go along, or SQLite replays a stale WAL over the file that replaced them. */
function moveAside(file: string, suffix: string): void {
  for (const part of DB_PARTS) {
    if (fs.existsSync(`${file}${part}`)) fs.renameSync(`${file}${part}`, `${file}${part}${suffix}`);
  }
}

function putBack(file: string, suffix: string): void {
  for (const part of DB_PARTS) {
    if (fs.existsSync(`${file}${part}${suffix}`))
      fs.renameSync(`${file}${part}${suffix}`, `${file}${part}`);
  }
}

/**
 * Unpack beside the target, verify, then swap, keeping the old file. Two
 * renames: if the second fails the first is undone. The caller closes the target.
 */
export async function restoreDb(
  options: RestoreOptions,
): Promise<{ replaced: string; inspection: Inspection }> {
  const { archive, target, now = Date.now() } = options;
  const suffix = `.replaced-${stamp(now)}`;
  const unpacked = path.join(path.dirname(target), `restore-${stamp(now)}.db`);
  try {
    await gunzipTo(archive, unpacked);
    const inspection = inspectDb(unpacked);
    if (inspection.integrity !== 'ok' || inspection.jobs === null || inspection.urls === null) {
      throw new Error(
        `${archive} failed verification: integrity_check ${inspection.integrity}, jobs ${inspection.jobs}, urls ${inspection.urls}`,
      );
    }
    moveAside(target, suffix);
    try {
      fs.renameSync(unpacked, target);
    } catch (err) {
      putBack(target, suffix);
      throw err;
    }
    return { replaced: `${target}${suffix}`, inspection };
  } finally {
    fs.rmSync(unpacked, { force: true });
  }
}
