import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';

// A real run and a real Stop over a fake fetcher, which starts a child of its own the way the real
// one starts the sidecar: a Stop that ends the run and leaves that child running strands a browser.
const { fakeRoot } = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return { fakeRoot: mkdtempSync(join(tmpdir(), 'postingwatch-fake-fetcher-')) };
});
vi.mock('@postingwatch/core/config', () => ({
  config: { api: { host: '127.0.0.1', port: 9 } },
  repoRoot: fakeRoot,
}));
// The child runs the CLI found from here, so the fake root holds the fake fetcher's CLI.
vi.mock('@postingwatch/core/paths', () => ({ repoRoot: fakeRoot }));
vi.mock('@postingwatch/core/debug', () => ({ log: vi.fn() }));
// The config above is a stub for a fake repo root; there is no settings file to reload.
vi.mock('@postingwatch/core/settings', () => ({ reloadSettings: vi.fn() }));

import { readFetchRun, startFetchRun, stopFetchRun } from '#src/fetch-run.js';

// Its sidecar is spawned the way sidecar.ts spawns the real one: in a group of its own, which the
// Stop reaches only because the fetcher passes the signal on. Each fake lives 60 s at most.
const PROCESS_TREE = pathToFileURL(
  path.resolve(import.meta.dirname, '../../core/src/process-tree.ts'),
).href;
const FAKE_FETCHER = `
import { spawn } from 'node:child_process';
import { TREE_SPAWN_OPTIONS, forwardExitSignals } from ${JSON.stringify(PROCESS_TREE)};
const sidecar = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { ...TREE_SPAWN_OPTIONS, stdio: 'ignore' });
forwardExitSignals(sidecar);
console.log('sidecar ' + sidecar.pid);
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

async function waitFor<T>(read: () => T | undefined, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`nothing after ${timeoutMs} ms`);
}

afterAll(() => fs.rmSync(fakeRoot, { recursive: true, force: true }));

describe('Stop on a real run', () => {
  it('ends the run and the child it started, and reads as stopped', async () => {
    const cli = path.join(fakeRoot, 'scripts', 'postingwatch.ts');
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.mkdirSync(path.join(fakeRoot, 'packages', 'fetcher'), { recursive: true });
    fs.writeFileSync(cli, FAKE_FETCHER);

    let ended = false;
    expect(startFetchRun(() => (ended = true))).toEqual({ ok: true });
    const sidecarPid = await waitFor(() => {
      const line = readFetchRun().lines.find((l) => l.startsWith('sidecar '));
      return line ? Number(line.split(' ')[1]) : undefined;
    });
    expect(isAlive(sidecarPid)).toBe(true);

    expect(stopFetchRun()).toEqual({ ok: true });

    await waitFor(() => (ended ? true : undefined));
    expect(readFetchRun().outcome).toBe('stopped');
    await waitFor(() => (isAlive(sidecarPid) ? undefined : true), 5000);
  }, 30_000);
});
