import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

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

// In container mode the sidecar is `docker exec`; spawning that is stood in for by a fake that
// answers every launch, so the test sees what was spawned without Docker.
const FAKE_CONTAINER_SIDECAR = `
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id } = JSON.parse(line);
    console.log(JSON.stringify({ id, ok: true, host: '127.0.0.1', port: 9999 }));
  });
`;
const DOCKER_ARGS = ['exec', '-i', 'postingwatch-browser', 'uv', 'run', '--script', 'sidecar.py'];

const container = vi.hoisted(() => ({
  isOn: false,
  ensure: vi.fn((): Promise<void> => Promise.resolve()),
}));
vi.mock('#src/browser-container.js', () => ({
  isContainerMode: () => container.isOn,
  ensureBrowserContainer: () => container.ensure(),
  getSidecarSpawn: () => ({ command: 'docker', args: DOCKER_ARGS }),
}));

const spawned = vi.hoisted(() => [] as Array<{ command: string; args: string[] }>);
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = (command: string, args: string[], options: object) => {
    spawned.push({ command, args });
    if (command !== 'docker') return actual.spawn(command, args, options);
    return actual.spawn(process.execPath, ['-e', FAKE_CONTAINER_SIDECAR], options);
  };
  return { ...actual, spawn };
});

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

describe('the sidecar in a browser container', () => {
  beforeEach(() => {
    spawned.length = 0;
  });
  afterEach(async () => {
    await shutdownSidecar(300);
    container.isOn = false;
    container.ensure.mockReset().mockResolvedValue(undefined);
    spawned.length = 0;
  });

  // The container cannot see this process's pid, so the sidecar would read its owner as gone.
  it('starts the container, then runs the sidecar through docker exec with no owner pid', async () => {
    container.isOn = true;

    expect(await launchBrowser({ profile: 'main', userDataDir: '/nowhere' })).toEqual({
      host: '127.0.0.1',
      port: 9999,
    });

    expect(container.ensure).toHaveBeenCalledOnce();
    expect(spawned).toEqual([{ command: 'docker', args: DOCKER_ARGS }]);
  });

  it('spawns one sidecar for two launches asked for while the container comes up', async () => {
    container.isOn = true;

    await Promise.all([
      launchBrowser({ profile: 'main', userDataDir: '/nowhere' }),
      launchBrowser({ profile: 'search', userDataDir: '/elsewhere' }),
    ]);

    expect(spawned.filter((s) => s.command === 'docker')).toHaveLength(1);
  });

  it('fails the launch with what kept the container from starting, and tries again next time', async () => {
    container.isOn = true;
    container.ensure.mockRejectedValueOnce(new Error('docker: command not found'));

    await expect(launchBrowser({ profile: 'main', userDataDir: '/nowhere' })).rejects.toThrow(
      'docker: command not found',
    );
    expect(spawned).toEqual([]);

    await launchBrowser({ profile: 'main', userDataDir: '/nowhere' });
    expect(spawned).toHaveLength(1);
  });

  it('passes the owner pid to uv when the container is off', async () => {
    const launch = launchBrowser({ profile: 'main', userDataDir: '/nowhere' }).catch(() => {});
    await waitFor(() => (spawned.length ? true : undefined));
    await shutdownSidecar(300);
    await launch;

    expect(container.ensure).not.toHaveBeenCalled();
    expect(spawned[0]?.command).toBe(process.execPath);
    expect(spawned[0]?.args.at(-1)).toBe(String(process.pid));
  });
});
