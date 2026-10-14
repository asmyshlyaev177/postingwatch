import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from './config.js';

const LOG_SUFFIX = '.log';
// Only recent runs need their logs for debugging; run and job history lives in postingwatch.db.
const MAX_LOG_FILES = 25;

/** Compact sortable run ID, e.g. "20260516-120145". */
export function newRunId(d = new Date()): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

let _runId = '';
let _logPath = '';
let _fd: number | null = null;

export function getRunId(): string {
  return _runId;
}

export function getLogPath(): string {
  return _logPath;
}

/**
 * Fresh run ID and log file, pruning older files of the same `prefix` to
 * MAX_LOG_FILES. The fetcher opens one per run, the API one per process.
 */
export function startRun(runId: string = newRunId(), prefix = 'debug'): string {
  closeLog();
  _runId = runId;
  _logPath = path.join(config.dataDir, `${prefix}-${_runId}${LOG_SUFFIX}`);
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(_logPath, '');
  // Keep the fd open for the whole run — appendFileSync reopens on every record,
  // which is the dominant cost once a run writes tens of thousands of lines.
  _fd = fs.openSync(_logPath, 'a');
  pruneOldLogs(`${prefix}-`);
  return runId;
}

export function closeLog(): void {
  if (_fd === null) return;
  try {
    fs.closeSync(_fd);
  } catch {
    /* ignore */
  }
  _fd = null;
}

function pruneOldLogs(prefix: string): void {
  let files: string[];
  try {
    files = fs.readdirSync(config.dataDir);
  } catch {
    return;
  }
  const logs = files
    .filter((f) => f.startsWith(prefix) && f.endsWith(LOG_SUFFIX))
    .map((f) => ({ f, path: path.join(config.dataDir, f) }))
    .map((e) => {
      let mtime = 0;
      try {
        mtime = fs.statSync(e.path).mtimeMs;
      } catch {
        /* ignore */
      }
      return { ...e, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);

  for (const stale of logs.slice(MAX_LOG_FILES)) {
    try {
      fs.unlinkSync(stale.path);
    } catch {
      /* ignore */
    }
  }
}

const CONSOLE_MAX = 250;

function truncate(s: string): string {
  return s.length <= CONSOLE_MAX
    ? s
    : `${s.slice(0, CONSOLE_MAX)}…(+${s.length - CONSOLE_MAX} chars)`;
}

export type Level = 'debug' | 'log' | 'warn' | 'error';

/**
 * One NDJSON line. `msg` is the human rendering and the console's; `event` plus
 * the extra fields are the dashboard's. A free-text log() has no `event`.
 */
export interface LogRecord {
  ts: string;
  level: Level;
  msg: string;
  event?: string;
  site?: string;
  [field: string]: unknown;
}

// Parallel workers interleave their lines, so every record carries its own site
// rather than leaving readers to infer it from the last "Checking:" line.
const siteContext = new AsyncLocalStorage<string>();

export function withSite<T>(site: string, fn: () => T): T {
  return siteContext.run(site, fn);
}

export function currentSite(): string | undefined {
  return siteContext.getStore();
}

function write(record: LogRecord): void {
  if (record.level !== 'debug') console[record.level](truncate(record.msg));
  if (_fd === null) return;
  fs.writeSync(_fd, JSON.stringify(record) + '\n');
}

/** One NDJSON record of typed fields, so readers never regex a message apart. */
export function logEvent(
  event: string,
  fields: Record<string, unknown>,
  msg: string,
  level: Level = 'log',
): void {
  const site = siteContext.getStore();
  write({ ts: new Date().toISOString(), level, event, ...(site ? { site } : {}), ...fields, msg });
}

/** Everything that isn't a dashboard-consumed event. Console-echoed above 'debug'. */
export function log(message: string, level: Level = 'log'): void {
  const site = siteContext.getStore();
  write({ ts: new Date().toISOString(), level, ...(site ? { site } : {}), msg: message });
}
