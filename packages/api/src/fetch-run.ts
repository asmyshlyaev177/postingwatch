import path from 'node:path';
import { getLocalApiUrl } from '@postingwatch/core/api-address';
import { spawnNodeChild, type ChildEnd, type NodeChild } from '@postingwatch/core/child-process';
import { config, repoRoot } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { reloadSettings } from '@postingwatch/core/settings';
import { getThreadPoolSize } from '@postingwatch/core/thread-pool-size';
import {
  RUN_STARTED_AT_ENV,
  type FetchRunQuery,
  type FetchRunState,
  type RunOutcome,
} from './contract.js';

/**
 * One fetch run, started from the dashboard. The API is the long-lived
 * process, so it owns the child; the run itself reports its own progress the
 * ordinary way, through `/api/fetch/state` and the postings it submits.
 */

/**
 * A whole run's output, which is what the dashboard shows — bounded only so a
 * process stuck printing cannot take the API down with it. A long run logs a
 * few thousand lines, so this is a ceiling rather than a working limit.
 */
const MAX_LINES = 20_000;
/** A chatty phase emits lines faster than anyone reads them; one frame carries the batch. */
const FLUSH_MS = 100;

/** A run owns its output, so a log line belongs to a run rather than to a buffer. */
interface Run {
  id: number;
  startedAt: number;
  endedAt: number | null;
  outcome: RunOutcome;
  exitCode: number | null;
  lines: string[];
  /** Lines shed off the front of this run once it passed MAX_LINES. */
  dropped: number;
}

/** The run in flight, or the last one to have ended — never an earlier one. */
let run: Run | null = null;
let child: NodeChild | null = null;
// From the clock, not 1: a tab keeps its log cursor across an API restart, and a run id the
// last process also used would honour it and skip the new run's opening lines.
let nextRunId = Date.now();
/** A stopped run dies of a signal, or exits 1 under taskkill, which would read as a failure. */
let stopping = false;
/** Told once the run is over, however it ended: a stopped one never reports its own end. */
let onEnded: (() => void) | null = null;

function push(line: string): void {
  if (!run) return;
  run.lines.push(line);
  if (run.lines.length > MAX_LINES) {
    run.lines.shift();
    run.dropped += 1;
  }
  scheduleFlush();
}

function settle(reason: string, outcome: RunOutcome, code: number | null): void {
  if (run) {
    run.outcome = outcome;
    run.exitCode = code;
    run.endedAt = Date.now();
  }
  push(`[run] ${reason}`);
  log(`[api] fetch run ${reason}`);
  child = null;
  stopping = false;
  const ended = onEnded;
  onEnded = null;
  ended?.();
}

/** How an end reads. The exit code stays what the process reported; `outcome` says how to take it. */
function endOf({ code, signal, error }: ChildEnd): {
  reason: string;
  outcome: RunOutcome;
  code: number | null;
} {
  if (error) return { reason: `could not start: ${error.message}`, outcome: 'failed', code: null };
  if (stopping) {
    return { reason: `stopped (${signal ?? `exit ${code ?? 0}`})`, outcome: 'stopped', code };
  }
  if (signal) return { reason: `killed (${signal})`, outcome: 'failed', code };
  if (code === null || code === 0)
    return { reason: 'finished (exit 0)', outcome: 'finished', code: 0 };
  return { reason: `failed (exit ${code})`, outcome: 'failed', code };
}

export type RunResult = { ok: true } | { ok: false; error: string };

export function startFetchRun(whenEnded?: () => void): RunResult {
  if (child) return { ok: false, error: 'A fetch run is already in flight.' };

  stopping = false;
  onEnded = whenEnded ?? null;
  // A new record, not a cleared buffer: the previous run's output goes with it.
  run = {
    id: nextRunId++,
    startedAt: Date.now(),
    endedAt: null,
    outcome: 'running',
    exitCode: null,
    lines: [],
    dropped: 0,
  };

  // The child takes its settings from this process's environment, which it treats as set in
  // the shell, so a hand edit to settings.jsonc reaches the run only through this reload.
  reloadSettings();
  // What `pnpm fetcher` runs, without pnpm (spawnNodeChild), in a tree a stop can end.
  const proc = spawnNodeChild({
    command: 'fetcher',
    cwd: path.join(repoRoot, 'packages', 'fetcher'),
    env: {
      ...process.env,
      // Set before the process starts libuv's pool (tsx's loader does), as the package.json script does.
      UV_THREADPOOL_SIZE: getThreadPoolSize(),
      // This API, whatever POSTINGWATCH_API_URL says: the run it starts reports back to it.
      POSTINGWATCH_API_URL: getLocalApiUrl(config.api.host, config.api.port),
      // The press, not the fetcher's process start after it: an outage in between stops this run,
      // and its report must not clear that outage.
      [RUN_STARTED_AT_ENV]: String(run.startedAt),
    },
    // `debug.write` console-echoes every record above 'debug', so the two streams carry what a
    // terminal shows.
    onLine: push,
    onEnd: (end) => {
      if (child !== proc) return; // a run that was replaced settles nothing
      const read = endOf(end);
      settle(read.reason, read.outcome, read.code);
    },
  });
  child = proc;
  push(`[run] started (pid ${proc.pid ?? '?'})`);
  log(`[api] fetch run started (pid ${proc.pid ?? '?'})`);
  return { ok: true };
}

/** A line from the API itself, beside the fetcher's output; none is kept before a first run. */
export function logToRun(line: string): void {
  push(line);
}

/** `reason` goes into the run's log, for a stop nobody asked for from the dashboard. */
export function stopFetchRun(reason?: string): RunResult {
  if (!child?.pid) return { ok: false, error: 'No fetch run is in flight.' };
  // A second press while the first is still ending found the tree half gone, failed, and turned
  // the stop into a failed run.
  if (stopping) return { ok: true };
  if (reason) push(`[run] stopping: ${reason}`);
  stopping = true;
  try {
    // The run's group, which passes the signal on to the sidecar's (forwardExitSignals); on Windows
    // taskkill takes the whole tree. The close it leads to is what settles the run.
    void child.kill();
  } catch (err) {
    stopping = false;
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  return { ok: true };
}

const NO_RUN: FetchRunState = {
  runId: null,
  outcome: null,
  startedAt: null,
  endedAt: null,
  exitCode: null,
  from: 0,
  lines: [],
};

export function readFetchRun(query: FetchRunQuery = { since: 0 }): FetchRunState {
  if (!run) return NO_RUN;
  // A cursor into a run that has ended would skip the head of this one.
  const since = query.runId === run.id ? query.since : 0;
  const from = Math.max(since, run.dropped);
  return {
    runId: run.id,
    outcome: run.outcome,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    exitCode: run.exitCode,
    from,
    lines: run.lines.slice(from - run.dropped),
  };
}

/** Live output. A per-reader cursor is what makes a mid-run join and a
 *  reconnect resume rather than replay. */
interface Reader {
  runId: number | undefined;
  cursor: number;
  send: (state: FetchRunState) => void;
}

const readers = new Set<Reader>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function serve(reader: Reader): void {
  const state = readFetchRun({ runId: reader.runId, since: reader.cursor });
  reader.runId = state.runId ?? undefined;
  reader.cursor = state.from + state.lines.length;
  reader.send(state);
}

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    for (const reader of readers) serve(reader);
  }, FLUSH_MS);
  // The API must still be able to exit with a reader attached.
  flushTimer.unref?.();
}

export function subscribeFetchRun(
  query: FetchRunQuery,
  send: (state: FetchRunState) => void,
): () => void {
  const reader: Reader = { runId: query.runId, cursor: query.since, send };
  readers.add(reader);
  serve(reader); // the backlog, before anything new arrives
  return () => readers.delete(reader);
}
