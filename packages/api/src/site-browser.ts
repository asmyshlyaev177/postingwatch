import { spawnNodeChild, type ChildEnd, type NodeChild } from '@postingwatch/core/child-process';
import { config, repoRoot } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { siteFrontPage } from '@postingwatch/core/job-site-lines';
import { reloadSettings } from '@postingwatch/core/settings';

/**
 * The scraping browser, opened from the dashboard on a walled board for a login by hand. The
 * API owns the child as it owns a fetch run; the script ends itself once the browser is closed.
 */

/** The board's front page as the settings file stands now, so a board added by hand opens. */
export function configuredSiteFrontPage(site: string): string | undefined {
  reloadSettings();
  return siteFrontPage(site, config.jobSites);
}

const open = new Set<NodeChild>();

function logEnd({ code, signal, error }: ChildEnd): void {
  if (error) {
    log(`[api] PostingWatch browser could not start: ${error.message}`, 'warn');
    return;
  }
  log(`[api] PostingWatch browser ended (${signal ?? `exit ${code ?? 0}`})`);
}

/** A second press attaches to the browser the first opened (`.postingwatch-cdp`), so each is its own child. */
export function openSiteBrowser(url: string): void {
  const proc: NodeChild = spawnNodeChild({
    command: 'browser',
    args: [url],
    cwd: repoRoot,
    onLine: (line) => log(line, 'debug'),
    onEnd: (end) => {
      open.delete(proc);
      logEnd(end);
    },
  });
  open.add(proc);
  log(`[api] PostingWatch browser opened on ${url} (pid ${proc.pid ?? '?'})`);
}

/** Ends every browser still open, with the API: left alone, one outlives it on POSIX. */
export function stopSiteBrowsers(): void {
  for (const proc of open) {
    try {
      void proc.kill();
    } catch (err) {
      log(`[api] PostingWatch browser kill failed: ${String(err)}`, 'warn');
    }
  }
  open.clear();
}
