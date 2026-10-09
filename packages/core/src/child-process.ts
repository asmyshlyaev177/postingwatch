import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { killProcessTree, TREE_SPAWN_OPTIONS } from './process-tree.js';

/** A URL, because `--import` would read a Windows path's drive letter as a scheme. */
export const TSX_LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

export type ChildStream = 'stdout' | 'stderr';

/** How a child ended: a signal, or the code it exited with. */
export interface ChildEnd {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the process never started, in which case code and signal are null. */
  error?: Error;
}

export interface TsxChildOptions {
  /** A TypeScript entry, resolved against `cwd`, or a bare node argv with `argv` instead. */
  script?: string;
  /** Node's own arguments ahead of the loader, for a test that runs `-e` source. */
  argv?: string[];
  args?: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  onLine?: (line: string, stream: ChildStream) => void;
  onEnd?: (end: ChildEnd) => void;
}

export interface TsxChild {
  pid: number | undefined;
  /** Settles once the process has closed, however it ended. */
  closed: Promise<ChildEnd>;
  /** Ends the whole tree. Throws at once if it is gone; otherwise resolves once the process has closed. */
  kill(signal?: NodeJS.Signals): Promise<ChildEnd>;
}

/** readline holds the partial line a chunk ends on, so a line reaches `onLine` whole. */
function captureLines(
  stream: Readable | null,
  name: ChildStream,
  onLine: TsxChildOptions['onLine'],
): void {
  if (!stream) return;
  readline.createInterface({ input: stream }).on('line', (line) => onLine?.(line, name));
}

function argvOf({ script, argv, args = [] }: TsxChildOptions): string[] {
  if (argv) return argv;
  if (!script) throw new Error('spawnTsxChild needs a script or an argv');
  return ['--import', TSX_LOADER, script, ...args];
}

// Never pnpm in front: on Windows it can be a .cmd, which spawn() runs only through a shell, and
// each process it adds is one more for a stop to reach.
/** A TypeScript child under tsx in this process's own node, as a tree a stop can end. */
export function spawnTsxChild(options: TsxChildOptions): TsxChild {
  const proc = spawn(process.execPath, argvOf(options), {
    cwd: options.cwd,
    env: options.env ?? process.env,
    ...TREE_SPAWN_OPTIONS,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  captureLines(proc.stdout, 'stdout', options.onLine);
  captureLines(proc.stderr, 'stderr', options.onLine);
  let isSettled = false;
  const closed = new Promise<ChildEnd>((resolve) => {
    const settle = (end: ChildEnd): void => {
      // A spawn failure fires `error` and then `close`; the first word is the one that counts.
      if (isSettled) return;
      isSettled = true;
      options.onEnd?.(end);
      resolve(end);
    };
    proc.on('error', (error) => settle({ code: null, signal: null, error }));
    proc.on('close', (code, signal) => settle({ code, signal }));
  });
  return {
    pid: proc.pid,
    closed,
    kill(signal) {
      if (!proc.pid) throw new Error('no process to kill');
      if (signal) killProcessTree(proc.pid, signal);
      else killProcessTree(proc.pid);
      return closed;
    },
  };
}
