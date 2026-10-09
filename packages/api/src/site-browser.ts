import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { config, repoRoot } from '@jobbot/core/config';
import { log } from '@jobbot/core/debug';
import { getSiteLines, isWebAddress } from '@jobbot/core/job-site-lines';
import { killProcessTree, TREE_SPAWN_OPTIONS } from '@jobbot/core/process-tree';
import { reloadSettings } from '@jobbot/core/settings';
import { TSX_LOADER } from './tsx-loader.js';

/**
 * The scraping browser, opened from the dashboard on a walled board for a login by hand. The
 * API owns the child as it owns a fetch run; the script ends itself once the browser is closed.
 */

const SCRIPT = path.join('scripts', 'start-browser.ts');

/** The front page of a configured board, where a login starts; undefined for a site the settings leave out. */
export function siteFrontPage(site: string): string | undefined {
  reloadSettings();
  const url = getSiteLines(config.jobSites)
    .map((line) => line.text)
    .filter(isWebAddress)
    .find((address) => new URL(address).hostname === site);
  return url && `${new URL(url).origin}/`;
}

const open = new Set<ChildProcess>();

function capture(stream: Readable | null): void {
  if (stream) {
    readline.createInterface({ input: stream }).on('line', (line) => log(line, 'debug'));
  }
}

/** A second press attaches to the browser the first opened (`.jobbot-cdp`), so each is its own child. */
export function openSiteBrowser(url: string): void {
  const proc = spawn(process.execPath, ['--import', TSX_LOADER, SCRIPT, url], {
    cwd: repoRoot,
    env: process.env,
    ...TREE_SPAWN_OPTIONS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  open.add(proc);
  capture(proc.stdout);
  capture(proc.stderr);
  log(`[api] jobbot browser opened on ${url} (pid ${proc.pid ?? '?'})`);
  proc.on('error', (err) => {
    open.delete(proc);
    log(`[api] jobbot browser could not start: ${err.message}`, 'warn');
  });
  proc.on('close', (code, signal) => {
    open.delete(proc);
    log(`[api] jobbot browser ended (${signal ?? `exit ${code ?? 0}`})`);
  });
}

/** Ends every browser still open, with the API: left alone, one outlives it on POSIX. */
export function stopSiteBrowsers(): void {
  for (const proc of open) {
    if (!proc.pid) continue;
    try {
      killProcessTree(proc.pid);
    } catch (err) {
      log(`[api] jobbot browser kill failed: ${String(err)}`, 'warn');
    }
  }
  open.clear();
}
