import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { repoRoot } from './paths.js';
import { killProcessTree, TREE_SPAWN_OPTIONS } from './process-tree.js';

/** What `scripts/postingwatch.ts`, and the bundle built from it, run. */
export const POSTINGWATCH_COMMANDS = [
  'start',
  'api',
  'fetcher',
  'browser',
  'shortcut',
  'upkeep',
] as const;
export type PostingWatchCommand = (typeof POSTINGWATCH_COMMANDS)[number];

export const CLI_SOURCE = path.join(repoRoot, 'scripts', 'postingwatch.ts');

/** A URL, because `--import` would read a Windows path's drive letter as a scheme. Resolved on
 *  use: the bundle runs where tsx is not installed. */
export const getTsxLoader = (): string =>
  pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/** Set by Bun alone, and true only inside what `bun compile` wrote. */
const isCompiledExecutable = (): boolean =>
  (globalThis as { Bun?: { isStandaloneExecutable?: boolean } }).Bun?.isStandaloneExecutable ===
  true;

/** The argv after execPath for `postingwatch <command>`: the command alone in a compiled executable, the
 *  bundle when this module was built into one, else the CLI's source under tsx. */
export function getCommandArgv(
  command: PostingWatchCommand,
  args: string[] = [],
  moduleUrl = import.meta.url,
  isCompiled = isCompiledExecutable(),
): string[] {
  // Before the path test: Bun keeps a compiled module's .ts path.
  if (isCompiled) return [command, ...args];
  const self = fileURLToPath(moduleUrl);
  if (!self.endsWith('.ts')) return [self, command, ...args];
  return ['--import', getTsxLoader(), CLI_SOURCE, command, ...args];
}

export type ChildStream = 'stdout' | 'stderr';

/** How a child ended: a signal, or the code it exited with. */
export interface ChildEnd {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the process never started, in which case code and signal are null. */
  error?: Error;
}

interface ChildIo {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  onLine?: (line: string, stream: ChildStream) => void;
  onEnd?: (end: ChildEnd) => void;
}

/** A PostingWatch command, or a bare node argv, for a test that runs `-e` source. */
export type NodeChildOptions = ChildIo &
  ({ command: PostingWatchCommand; args?: string[] } | { argv: string[] });

export interface NodeChild {
  pid: number | undefined;
  /** Settles once the process has closed, however it ended. */
  closed: Promise<ChildEnd>;
  /** Ends the whole tree. Throws at once if it is gone; otherwise resolves once the process has closed. */
  kill(signal?: NodeJS.Signals): Promise<ChildEnd>;
}

/** readline holds the partial line a chunk ends on, so a line reaches `onLine` whole. */
function captureLines(stream: Readable | null, name: ChildStream, onLine: ChildIo['onLine']): void {
  if (!stream) return;
  readline.createInterface({ input: stream }).on('line', (line) => onLine?.(line, name));
}

const argvOf = (options: NodeChildOptions): string[] =>
  'argv' in options ? options.argv : getCommandArgv(options.command, options.args);

// Never pnpm in front: on Windows it can be a .cmd, which spawn() runs only through a shell, and
// each process it adds is one more for a stop to reach.
/** A child in this process's own node, as a tree a stop can end. */
export function spawnNodeChild(options: NodeChildOptions): NodeChild {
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
