/**
 * Talks to the SeleniumBase sidecar ([sidecar.py](../../browser-sidecar/sidecar.py)),
 * which owns every browser launch. One child per run, JSON per line over its pipes.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { repoRoot } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import {
  forwardExitSignals,
  killProcessTree,
  TREE_SPAWN_OPTIONS,
} from '@postingwatch/core/process-tree';
import { findUv, getSidecarArgs, getUvEnv } from './uv.js';

// The first `uv run` after a dependency change resolves the environment before
// the browser even starts; later launches take seconds.
const LAUNCH_TIMEOUT_MS = 120_000;

// The solver walks a long selector list with a sleep between each probe, so it
// is slow to say no; the caller still has its own manual fallback after this.
const SOLVE_TIMEOUT_MS = 60_000;

/** Child pipes are net.Sockets at runtime, but typed as plain streams. */
const unref = (stream: NodeJS.ReadableStream | NodeJS.WritableStream | null): void =>
  (stream as unknown as { unref?: () => void } | null)?.unref?.();

export interface CdpEndpoint {
  host: string;
  port: number;
}

export interface LaunchRequest {
  /** Names the browser to reuse across calls, not a profile directory. */
  profile: 'main' | 'search';
  userDataDir: string;
  binary?: string | null;
  args?: string[];
  /** Both set = attach to that endpoint instead of launching. */
  host?: string;
  port?: number;
  /** The sidecar records the window's bounds there while the browser runs, for the next launch. */
  windowFile?: string;
}

interface Reply {
  id?: number;
  ok?: boolean;
  error?: string;
  host?: string;
  port?: number;
  solved?: boolean;
  reason?: string;
}

let child: ChildProcess | null = null;
let nextId = 1;
const pending = new Map<number, (reply: Reply) => void>();

function failAllPending(reason: string): void {
  for (const [id, resolve] of pending) resolve({ id, ok: false, error: reason });
  pending.clear();
}

/** SeleniumBase logs to stdout too, so anything unparseable is skipped. */
function consumeLine(line: string): void {
  let reply: Reply;
  try {
    reply = JSON.parse(line) as Reply;
  } catch {
    if (line.trim()) log(`[sidecar] ${line.trim()}`, 'debug');
    return;
  }
  const resolve = typeof reply.id === 'number' ? pending.get(reply.id) : undefined;
  if (!resolve) return;
  pending.delete(reply.id!);
  resolve(reply);
}

function startChild(): ChildProcess {
  // The pid lets the child end itself when this process dies without closing stdin. A tree of its
  // own, so the kill in shutdownSidecar reaches Python and its browsers, not only the uv wrapper.
  const proc = spawn(findUv() ?? 'uv', getSidecarArgs([String(process.pid)]), {
    ...TREE_SPAWN_OPTIONS,
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: repoRoot,
    env: getUvEnv(),
  });
  // Its own group misses a Stop or a Ctrl+C, which a browser mid-launch then outlived.
  forwardExitSignals(proc);

  let buffer = '';
  proc.stdout!.setEncoding('utf8');
  proc.stdout!.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) consumeLine(line);
  });
  proc.stderr!.setEncoding('utf8');
  proc.stderr!.on('data', (chunk: string) => log(`[sidecar] ${chunk.trimEnd()}`, 'debug'));

  proc.on('error', (err) => {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    const hint = missing ? ' — uv is not installed, and `pnpm start` installs it' : '';
    failAllPending(`sidecar failed to start: ${err.message}${hint}`);
    child = null;
  });
  proc.on('exit', (code, signal) => {
    failAllPending(`sidecar exited (code ${code}, signal ${signal})`);
    child = null;
  });

  // Unreffed so a finished run can exit; the child then reads EOF on stdin and
  // takes its browsers down with it.
  proc.unref();
  unref(proc.stdout);
  unref(proc.stderr);
  unref(proc.stdin);
  return proc;
}

async function request(cmd: string, payload: object, timeoutMs: number): Promise<Reply> {
  child ??= startChild();
  const id = nextId++;
  const reply = await new Promise<Reply>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ id, ok: false, error: `sidecar ${cmd} timed out after ${timeoutMs} ms` });
    }, timeoutMs);
    pending.set(id, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    child!.stdin!.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
  });
  if (!reply.ok) throw new Error(reply.error ?? `sidecar ${cmd} failed`);
  return reply;
}

/** Launches (or attaches to) a browser and returns its CDP endpoint. */
export async function launchBrowser(req: LaunchRequest): Promise<CdpEndpoint> {
  const reply = await request('launch', req, LAUNCH_TIMEOUT_MS);
  if (!reply.host || !reply.port) throw new Error('sidecar returned no endpoint');
  log(`[sidecar] ${req.profile} browser at ${reply.host}:${reply.port}`);
  return { host: reply.host, port: reply.port };
}

/**
 * Asks SeleniumBase to click the captcha widget in one tab. False when it finds
 * none it recognises — it detects Turnstile, reCAPTCHA, hCaptcha and Friendly.
 */
export async function solveCaptcha(
  profile: LaunchRequest['profile'],
  targetId: string,
): Promise<boolean> {
  if (!child) return false;
  const reply = await request('solve', { profile, targetId }, SOLVE_TIMEOUT_MS);
  if (!reply.solved && reply.reason) log(`[sidecar] solve declined: ${reply.reason}`, 'debug');
  return reply.solved === true;
}

/**
 * Ends the sidecar and the browsers it owns. Closing stdin is the clean path —
 * the child stops each browser on EOF — with a kill only if it overstays.
 */
export async function shutdownSidecar(timeoutMs = 10_000): Promise<void> {
  const proc = child;
  if (!proc) return;
  child = null;
  failAllPending('sidecar shutting down');
  // Re-reffed, or an already-idle event loop exits before the child is gone.
  proc.ref();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      log('[sidecar] did not exit in time — killing it and its browsers', 'warn');
      try {
        if (proc.pid) killProcessTree(proc.pid, 'SIGKILL');
      } catch (err) {
        log(`[sidecar] kill failed: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      }
      resolve();
    }, timeoutMs);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    proc.stdin?.end();
  });
  log('[sidecar] stopped', 'debug');
}

/** Holds this process open while the sidecar runs, for `pnpm start-browser`. */
export function keepSidecarAlive(): void {
  child?.ref();
}

/** Stops a launched browser so the next launch can take the profile. */
export async function closeBrowser(profile: LaunchRequest['profile']): Promise<void> {
  if (!child) return;
  await request('close', { profile }, 30_000);
}
