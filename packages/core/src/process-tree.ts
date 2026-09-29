import { spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';

const isWindows = process.platform === 'win32';

// What a stop, a Ctrl+C and a closed terminal send; each ends a process that does not handle it.
const EXIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

// By full path: for a bare name, Windows looks in the current folder first.
const TASKKILL = path.win32.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'taskkill.exe',
);

/**
 * For a child whose whole tree must end with it: its own process group on POSIX. Not on Windows,
 * where a detached child has no console and each console program under it opens a window.
 */
export const TREE_SPAWN_OPTIONS = { detached: !isWindows, windowsHide: true } as const;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Ends a child spawned with TREE_SPAWN_OPTIONS: its process group on POSIX, its whole tree on
 *  Windows. Throws if it is gone. */
export function killProcessTree(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (!isWindows) {
    process.kill(-pid, signal);
    return;
  }
  if (!isAlive(pid)) throw new Error(`no process ${pid}`);
  // No signals and no groups on Windows: taskkill follows parent pids, and /F because a console
  // program has no window to ask to close.
  const taskkill = spawnSync(TASKKILL, ['/pid', String(pid), '/T', '/F'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (taskkill.error) throw taskkill.error;
  // /T also fails on a process that ended during its walk, as Brave's helpers do; the root going is
  // what the stop asked for.
  if (taskkill.status !== 0 && isAlive(pid)) {
    throw new Error(taskkill.stderr.trim() || `taskkill exited with ${taskkill.status}`);
  }
}

/**
 * A child spawned with TREE_SPAWN_OPTIONS misses the signals a stop or a Ctrl+C sends this process's
 * group: each is passed on to the child's tree, then ends this process as it would have.
 */
export function forwardExitSignals(child: ChildProcess): void {
  const stopForwarding = (): void => {
    for (const signal of EXIT_SIGNALS) process.off(signal, forward);
  };
  function forward(signal: NodeJS.Signals): void {
    stopForwarding();
    try {
      if (child.pid) killProcessTree(child.pid, signal);
    } catch {
      // Gone already, which is what the signal was for.
    }
    process.kill(process.pid, signal);
  }
  for (const signal of EXIT_SIGNALS) process.on(signal, forward);
  child.once('exit', stopForwarding);
}
