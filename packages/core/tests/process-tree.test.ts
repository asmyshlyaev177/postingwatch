import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { describe, it, expect } from 'vitest';
import { killProcessTree, TREE_SPAWN_OPTIONS } from '#src/process-tree.js';

// Real processes, on whatever OS runs the suite: a fetch run is node over uv over Python over a
// browser, and the one thing that matters is that nothing under the killed pid survives it. Each
// fake lives 60 s at most, so a failed assertion leaves nothing running for long.
const PARENT = `
  const { spawn } = require('node:child_process');
  const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  console.log(grandchild.pid);
  setTimeout(() => {}, 60_000);
`;

// The fetcher's layout: its sidecar leads a group of its own, which a stop sent to the fetcher's
// group never reaches. Node runs the helper's TypeScript without tsx.
const PROCESS_TREE = pathToFileURL(
  path.resolve(import.meta.dirname, '../src/process-tree.ts'),
).href;
const FORWARDING_PARENT = `
  import { spawn } from 'node:child_process';
  import { TREE_SPAWN_OPTIONS, forwardExitSignals } from ${JSON.stringify(PROCESS_TREE)};
  const sidecar = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { ...TREE_SPAWN_OPTIONS, stdio: 'ignore' });
  forwardExitSignals(sidecar);
  console.log(sidecar.pid);
  setTimeout(() => {}, 60_000);
`;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

async function waitUntilGone(pid: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

async function startParent(source: string, nodeArgs: string[] = []) {
  const parent = spawn(process.execPath, [...nodeArgs, '-e', source], {
    ...TREE_SPAWN_OPTIONS,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const lines = readline.createInterface({ input: parent.stdout });
  const [firstLine] = (await once(lines, 'line')) as [string];
  lines.close();
  return { parent, childPid: Number(firstLine) };
}

describe('killProcessTree', () => {
  it('ends the child and the process the child started', async () => {
    const { parent, childPid } = await startParent(PARENT);
    expect(isAlive(childPid)).toBe(true);

    const exited = once(parent, 'exit');
    killProcessTree(parent.pid!);

    await exited;
    expect(await waitUntilGone(childPid)).toBe(true);
  });

  it('throws for a process that is already gone, so a stop can say it failed', async () => {
    const child = spawn(process.execPath, ['-e', ''], { ...TREE_SPAWN_OPTIONS, stdio: 'ignore' });
    await once(child, 'exit');

    expect(() => killProcessTree(child.pid!)).toThrow();
  });
});

describe('forwardExitSignals', () => {
  it('passes a stop on to a child that leads a group of its own, then dies of it', async () => {
    const { parent, childPid } = await startParent(FORWARDING_PARENT, ['--input-type=module']);
    expect(isAlive(childPid)).toBe(true);

    const exited = once(parent, 'exit');
    killProcessTree(parent.pid!);

    const [, signal] = (await exited) as [number | null, NodeJS.Signals | null];
    // Windows has no signals: taskkill ends the process with exit code 1.
    if (process.platform !== 'win32') expect(signal).toBe('SIGTERM');
    expect(await waitUntilGone(childPid)).toBe(true);
  });
});
