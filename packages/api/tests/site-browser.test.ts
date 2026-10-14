import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Server } from 'node:http';
import path from 'node:path';

vi.hoisted(() => {
  process.env.SETTINGS_FILE = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-browser-${process.pid}.jsonc`;
});

vi.mock('@postingwatch/core/debug', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: (_s: string, fn: () => unknown) => fn(),
  newRunId: () => 'run',
}));
vi.mock('@postingwatch/core/health/site-health', () => ({ degradedSites: () => [] }));
vi.mock('@postingwatch/core/process-tree', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@postingwatch/core/process-tree')>()),
  killProcessTree: vi.fn(),
}));

// No real script: it launches the scraping browser on the live profile.
const spawned = vi.hoisted(() => ({ children: [] as FakeChild[], args: [] as unknown[][] }));

vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events');
  const { Readable } = await import('node:stream');
  let nextPid = 5000;
  class Child extends EventEmitter {
    pid = nextPid++;
    stdout = new Readable({ read() {} });
    stderr = new Readable({ read() {} });
  }
  return {
    spawn: vi.fn((...args: unknown[]) => {
      const child = new Child();
      spawned.children.push(child as unknown as FakeChild);
      spawned.args.push(args);
      return child;
    }),
  };
});

interface FakeChild {
  pid: number;
  emit(event: string, ...args: unknown[]): boolean;
}

import { repoRoot } from '@postingwatch/core/config';
import { killProcessTree, TREE_SPAWN_OPTIONS } from '@postingwatch/core/process-tree';
import { closeDb, openDb } from '@postingwatch/core/db';
import { createApp } from '#src/server.js';
import type { App } from '#src/server.js';
import { stopSiteBrowsers } from '#src/site-browser.js';

let app: App;
let server: Server;
let base: string;

const call = async (
  method: string,
  path: string,
  body?: unknown,
  contentType = 'application/json',
) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': contentType },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};

const open = (site: string) => call('POST', '/api/browser', { site });

beforeAll(async () => {
  openDb(':memory:');
  app = createApp();
  await new Promise<void>((resolve) => {
    server = app.createServer().listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as { port: number };
  base = `http://127.0.0.1:${port}`;
  await call('PATCH', '/api/settings', {
    jobSites:
      '// needs a login\nhttps://www.indeed.com/jobs?q=react\nhttps://www.indeed.com/jobs?q=vue',
  });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
});

beforeEach(() => {
  vi.mocked(killProcessTree).mockClear();
  stopSiteBrowsers();
  spawned.children.length = 0;
  spawned.args.length = 0;
});

describe('opening a board in the PostingWatch browser', () => {
  it("runs the browser command on the board's front page, from the repo root", async () => {
    const { status, json } = await open('www.indeed.com');

    expect(status).toBe(202);
    expect(json).toEqual({ url: 'https://www.indeed.com/' });
    expect(spawned.args).toHaveLength(1);
    const [command, args, options] = spawned.args[0] as [string, string[], Record<string, unknown>];
    expect(command).toBe(process.execPath);
    expect(args.slice(-3)).toEqual([
      path.join(repoRoot, 'scripts', 'postingwatch.ts'),
      'browser',
      'https://www.indeed.com/',
    ]);
    expect(args[0]).toBe('--import');
    expect(options).toMatchObject({ cwd: repoRoot, ...TREE_SPAWN_OPTIONS });
  });

  // The profile holds every board login, so only a board from the settings may be opened in it.
  it('refuses a site the job sites do not list', async () => {
    const { status, json } = await open('evil.example');

    expect(status).toBe(404);
    expect(json).toEqual({ error: 'no job site on evil.example' });
    expect(spawned.args).toHaveLength(0);
  });

  it('takes JSON only, like the run control', async () => {
    const { status } = await call('POST', '/api/browser', { site: 'www.indeed.com' }, 'text/plain');
    expect(status).toBe(415);
    expect(spawned.args).toHaveLength(0);
  });

  it('ends the browsers still open with the API, not one the person already closed', async () => {
    await open('www.indeed.com');
    await open('www.indeed.com');
    const [closed, left] = spawned.children;
    closed.emit('close', 0, null);

    stopSiteBrowsers();

    expect(vi.mocked(killProcessTree).mock.calls).toEqual([[left.pid]]);
  });
});
