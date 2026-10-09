import path from 'node:path';
import { spawnTsxChild, type ChildEnd, type TsxChild } from '@jobbot/core/child-process';
import { config, repoRoot } from '@jobbot/core/config';
import { log } from '@jobbot/core/debug';
import { siteFrontPage } from '@jobbot/core/job-site-lines';
import { reloadSettings } from '@jobbot/core/settings';

/**
 * The scraping browser, opened from the dashboard on a walled board for a login by hand. The
 * API owns the child as it owns a fetch run; the script ends itself once the browser is closed.
 */

const SCRIPT = path.join('scripts', 'start-browser.ts');

/** The board's front page as the settings file stands now, so a board added by hand opens. */
export function configuredSiteFrontPage(site: string): string | undefined {
  reloadSettings();
  return siteFrontPage(site, config.jobSites);
}

const open = new Set<TsxChild>();

function logEnd({ code, signal, error }: ChildEnd): void {
  if (error) {
    log(`[api] jobbot browser could not start: ${error.message}`, 'warn');
    return;
  }
  log(`[api] jobbot browser ended (${signal ?? `exit ${code ?? 0}`})`);
}

/** A second press attaches to the browser the first opened (`.jobbot-cdp`), so each is its own child. */
export function openSiteBrowser(url: string): void {
  const proc: TsxChild = spawnTsxChild({
    script: SCRIPT,
    args: [url],
    cwd: repoRoot,
    onLine: (line) => log(line, 'debug'),
    onEnd: (end) => {
      open.delete(proc);
      logEnd(end);
    },
  });
  open.add(proc);
  log(`[api] jobbot browser opened on ${url} (pid ${proc.pid ?? '?'})`);
}

/** Ends every browser still open, with the API: left alone, one outlives it on POSIX. */
export function stopSiteBrowsers(): void {
  for (const proc of open) {
    try {
      void proc.kill();
    } catch (err) {
      log(`[api] jobbot browser kill failed: ${String(err)}`, 'warn');
    }
  }
  open.clear();
}
