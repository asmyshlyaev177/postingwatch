/**
 * The browser container's check and image build, run when the setting turns it on. One API
 * process, so its status lives in memory.
 */

import type { BrowserContainerMode } from '@postingwatch/core/browser-container-modes';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import type { GpuMode } from '@postingwatch/fetcher/browser-container-deps';
import type { BrowserContainerStatus } from './contract.js';

const LOG_LINES = 200;

const getIdleStatus = (mode: BrowserContainerMode): BrowserContainerStatus => ({
  mode,
  state: 'off',
  checks: [],
  agentPrompt: null,
  log: [],
  startedAt: null,
  endedAt: null,
  error: null,
});

let status = getIdleStatus('off');
let inFlight: Promise<void> | null = null;
// Whether this process ever had the container on: only then is the container its to stop.
let hasHadContainerOn = false;

const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function getBrowserContainerStatus(): BrowserContainerStatus {
  if (config.browserContainer === 'off') return getIdleStatus('off');
  return { ...status, checks: [...status.checks], log: [...status.log] };
}

const appendLogLine = (line: string): void => {
  status.log.push(line);
  if (status.log.length > LOG_LINES) status.log.shift();
};

async function buildImage(): Promise<void> {
  status = { ...status, state: 'building', startedAt: Date.now() };
  try {
    const { buildBrowserImage } = await import('@postingwatch/fetcher/browser-container');
    const build = await buildBrowserImage(appendLogLine);
    status = { ...status, state: 'ready', endedAt: Date.now() };
    log(`[browser-container] image ${build === 'fresh' ? 'already up to date' : 'built'}`);
  } catch (err) {
    status = { ...status, state: 'failed', endedAt: Date.now(), error: describeError(err) };
    log(`[browser-container] image build failed: ${status.error}`, 'error');
  }
}

async function checkThenBuild(mode: GpuMode): Promise<void> {
  // Set before the first await, so a caller reading right after the kick sees it.
  status = { ...getIdleStatus(mode), state: 'checking' };
  // Loaded on first use: the API needs the fetcher's browser code only once the container is on.
  const deps = await import('@postingwatch/fetcher/browser-container-deps');
  const checks = await deps.checkContainerDeps(mode);
  status = { ...status, checks };
  const absent = checks.filter((check) => check.status === 'missing');
  if (absent.length === 0) return buildImage();
  status = {
    ...status,
    state: 'missing',
    agentPrompt: deps.getAgentPrompt(mode, checks, deps.getMachineInfo()),
  };
  log(`[browser-container] missing: ${absent.map((check) => check.title).join('; ')}`, 'warn');
}

async function runOnce(mode: BrowserContainerMode): Promise<void> {
  if (mode === 'off') {
    status = getIdleStatus('off');
    return;
  }
  hasHadContainerOn = true;
  try {
    await checkThenBuild(mode);
  } catch (err) {
    status = { ...status, state: 'failed', endedAt: Date.now(), error: describeError(err) };
  }
}

// A save that changed the mode mid-run must not leave the status describing the old one.
async function runUntilModeSettles(): Promise<void> {
  let mode = config.browserContainer;
  await runOnce(mode);
  while (config.browserContainer !== mode) {
    mode = config.browserContainer;
    await runOnce(mode);
  }
}

/** Checks the machine and, when nothing is missing, builds a stale image. Callers share a run in flight. */
export function refreshBrowserContainer(): Promise<void> {
  inFlight ??= runUntilModeSettles().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Not awaited: a first build downloads ~2 GB, and the dashboard follows it on the status route. */
export function startBrowserContainerRefresh(): void {
  refreshBrowserContainer().catch((err: unknown) => {
    log(`[browser-container] ${describeError(err)}`, 'error');
  });
}

/** The status, starting a first run for a mode set by hand in settings.jsonc that none has run for. */
export function readBrowserContainerStatus(): BrowserContainerStatus {
  const mode = config.browserContainer;
  if (mode !== 'off' && status.mode !== mode && !inFlight) startBrowserContainerRefresh();
  return getBrowserContainerStatus();
}

/** Runs the container, if it is not up, and settles once neko answers; the dashboard's Browser link waits on it. */
export async function startBrowserContainer(): Promise<void> {
  // Marked before the start, so a shutdown mid-start still stops what it ran.
  hasHadContainerOn = true;
  const { ensureBrowserContainer } = await import('@postingwatch/fetcher/browser-container');
  await ensureBrowserContainer();
}

/**
 * For the API's shutdown: the container's browsers and GPU have no use once it is gone. An API
 * that never had it on leaves it be: the e2e suite's scratch APIs stopped the user's (2026-10-28).
 */
export async function stopBrowserContainerOnExit(): Promise<void> {
  if (!hasHadContainerOn && config.browserContainer === 'off') return;
  try {
    const { stopBrowserContainer } = await import('@postingwatch/fetcher/browser-container');
    await stopBrowserContainer();
  } catch (err) {
    log(
      `[browser-container] stop on exit failed: ${err instanceof Error ? err.message : err}`,
      'warn',
    );
  }
}
