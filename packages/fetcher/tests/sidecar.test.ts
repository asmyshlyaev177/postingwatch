import { describe, it, expect, vi } from 'vitest';

// A fake sidecar that ignores its stdin closing and has a child of its own, the way `uv run` has
// Python and Python has the browsers. Killing only the process spawned left those running. Each
// fake lives 60 s at most, so a failed assertion leaves nothing running for long.
const FAKE_SIDECAR = `
  const { spawn } = require('node:child_process');
  const browser = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' });
  console.log('browser ' + browser.pid);
  setTimeout(() => {}, 60_000);
`;

const logged = vi.hoisted(() => [] as string[]);

vi.mock('@postingwatch/core/config', () => ({ repoRoot: process.cwd() }));
vi.mock('@postingwatch/core/debug', () => ({ log: (line: string) => logged.push(line) }));
vi.mock('#src/uv.js', () => ({
  findUv: () => process.execPath,
  getSidecarArgs: (args: string[]) => ['-e', FAKE_SIDECAR, ...args],
  getUvEnv: () => process.env,
}));

import { launchBrowser, shutdownSidecar } from '#src/sidecar.js';

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

async function waitFor<T>(read: () => T | undefined, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`nothing after ${timeoutMs} ms`);
}

describe('shutdownSidecar', () => {
  it('kills the whole tree of a sidecar that overstays its stdin closing', async () => {
    const launch = launchBrowser({ profile: 'main', userDataDir: '/nowhere' }).catch(
      (err: Error) => err,
    );
    const browserPid = await waitFor(() => {
      const line = logged.find((l) => l.startsWith('[sidecar] browser '));
      return line ? Number(line.split(' ').at(-1)) : undefined;
    });
    expect(isAlive(browserPid)).toBe(true);

    await shutdownSidecar(300);

    expect(await launch).toBeInstanceOf(Error);
    expect(await waitFor(() => (isAlive(browserPid) ? undefined : true), 5000)).toBe(true);
  }, 20_000);

  // The sidecar leads a group of its own, so a Stop or a Ctrl+C that ends this process reaches it
  // only through these; process-tree.test.ts shows the forwarding itself.
  it('passes the signals that end a run on to the sidecar while it runs', async () => {
    const before = process.listenerCount('SIGTERM');
    const launch = launchBrowser({ profile: 'main', userDataDir: '/nowhere' }).catch(
      (err: Error) => err,
    );
    await waitFor(() => (process.listenerCount('SIGTERM') > before ? true : undefined));
    expect(process.listenerCount('SIGINT')).toBeGreaterThan(0);

    await shutdownSidecar(300);
    await launch;

    expect(
      await waitFor(() => (process.listenerCount('SIGTERM') === before ? true : undefined)),
    ).toBe(true);
  }, 20_000);
});
