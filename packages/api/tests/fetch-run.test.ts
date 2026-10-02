import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Server } from 'node:http';

vi.hoisted(() => {
  process.env.SETTINGS_FILE = `${process.env.TMPDIR ?? '/tmp'}/jobbot-run-${process.pid}.jsonc`;
  // Not the live .env either: its keys would decide the address a test here checks.
  process.env.ENV_FILE = `${process.env.TMPDIR ?? '/tmp'}/jobbot-run-${process.pid}.env`;
});

vi.mock('@jobbot/core/debug', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: (_s: string, fn: () => unknown) => fn(),
  newRunId: () => 'run',
}));
vi.mock('@jobbot/core/health/site-health', () => ({ degradedSites: () => [] }));
// The fake child below has no tree to end; process-tree.test.ts ends a real one.
vi.mock('@jobbot/core/process-tree', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@jobbot/core/process-tree')>()),
  killProcessTree: vi.fn(),
}));

// No real fetcher: a run drives a browser, spends LLM credit and messages
// Telegram. The fake answers the same interface the module reads — pid, the two
// streams, and the two events it settles on.
const spawned = vi.hoisted(() => ({ children: [] as FakeChild[], args: [] as unknown[][] }));

vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events');
  const { Readable } = await import('node:stream');
  class Child extends EventEmitter {
    pid = 4242;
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
  stdout: { push(chunk: string | null): void };
  stderr: { push(chunk: string | null): void };
  emit(event: string, ...args: unknown[]): boolean;
}

import fs from 'node:fs';
import path from 'node:path';
import { getLocalApiUrl } from '@jobbot/core/api-address';
import { config, rebuildConfig, repoRoot, settingsFile } from '@jobbot/core/config';
import { killProcessTree, TREE_SPAWN_OPTIONS } from '@jobbot/core/process-tree';
import { getThreadPoolSize } from '@jobbot/core/thread-pool-size';
import { closeDb, openDb } from '@jobbot/core/db';
import { createApp } from '#src/server.js';
import type { App } from '#src/server.js';
import type { FetchRunState } from '#src/contract.js';
import { connect, openedOf } from './socket-client.js';

let app: App;
let server: Server;
let base: string;
const onFetchState = vi.fn();

const call = async (method: string, path: string, headers: Record<string, string> = {}) => {
  const res = await fetch(`${base}${path}`, { method, headers });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};

// The dashboard starts a run with no body to send, so the guard on this route
// must not read as "no body, no content-type" — `req.is()` does exactly that.
const json = (method: string, path: string) =>
  call(
    method,
    path,
    method === 'POST' ? { 'content-type': 'application/json', 'content-length': '0' } : {},
  );

const latest = (): FakeChild => spawned.children[spawned.children.length - 1];

/** The log is written from a stream, so a line lands a tick after it is pushed. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

// Reads the way the dashboard does: a cursor, and the run it belongs to. Each
// read returns what is new since the last, so one test's lines stay out of the
// next one's — and a cursor from an ended run is answered at that run's head.
let at: { runId: number | null; since: number } = { runId: null, since: 0 };

function query(): string {
  const params = new URLSearchParams({ since: String(at.since) });
  if (at.runId !== null) params.set('runId', String(at.runId));
  return String(params);
}

async function read(): Promise<FetchRunState> {
  const state = (await json('GET', `/api/fetch/run?${query()}`)).json as FetchRunState;
  at = { runId: state.runId, since: state.from + state.lines.length };
  return state;
}

beforeAll(async () => {
  openDb(':memory:');
  app = createApp({ onFetchState });
  await new Promise<void>((resolve) => {
    server = app.createServer().listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as { port: number };
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await read(); // a run's log outlives it, so each test starts from its own tail
});

/** Ends whatever run is in flight, so each test starts from idle. */
async function endRun(code = 0): Promise<void> {
  latest().emit('close', code, null);
  await settle();
}

/**
 * Opens the log socket, runs `act`, and returns the frames it pushed once `wantLines` lines have
 * arrived. Frames are collected rather than counted because the server batches a burst into one.
 */
async function readLog(
  at: string,
  wantLines: number,
  act: () => Promise<void> | void,
): Promise<{ frames: FetchRunState[]; seen: string[] }> {
  const log = openedOf(await connect(`${base.replace(/^http/, 'ws')}/api/fetch/log?${at}`, base));
  await act();
  const linesIn = (frames: unknown[]) => (frames as FetchRunState[]).flatMap((f) => f.lines);
  const frames = (await log.until((m) => linesIn(m).length >= wantLines)) as FetchRunState[];
  log.close();
  return { frames, seen: linesIn(frames) };
}

describe('the run control', () => {
  it('starts the fetcher under tsx in this API own node, as a tree a stop can end', async () => {
    const started = await json('POST', '/api/fetch/run');
    expect(started.status).toBe(202);
    expect((started.json as FetchRunState).outcome).toBe('running');

    const [command, args, options] = spawned.args[spawned.args.length - 1] as [
      string,
      string[],
      { cwd: string; env: NodeJS.ProcessEnv },
    ];
    // Never pnpm, which can be a .cmd on Windows that spawn() cannot run without a shell.
    expect(command).toBe(process.execPath);
    expect(args).toEqual([
      '--import',
      expect.stringMatching(/^file:.*tsx\/dist\/loader\.mjs$/),
      'src/index.ts',
    ]);
    expect(options).toMatchObject({
      cwd: path.join(repoRoot, 'packages', 'fetcher'),
      ...TREE_SPAWN_OPTIONS,
    });
    // What `pnpm fetcher` sets, from the same rule.
    expect(options.env.UV_THREADPOOL_SIZE).toBe(getThreadPoolSize());

    await endRun();
  });

  it('sends the run to this API, whatever JOBBOT_API_URL says', async () => {
    const elsewhere = process.env.JOBBOT_API_URL;
    process.env.JOBBOT_API_URL = 'http://elsewhere.invalid:9';
    rebuildConfig();
    try {
      expect(config.api.url).toBe('http://elsewhere.invalid:9');
      await json('POST', '/api/fetch/run');
    } finally {
      if (elsewhere === undefined) delete process.env.JOBBOT_API_URL;
      else process.env.JOBBOT_API_URL = elsewhere;
      rebuildConfig();
    }

    const [, , options] = spawned.args[spawned.args.length - 1] as [
      string,
      string[],
      { env: NodeJS.ProcessEnv },
    ];
    expect(options.env.JOBBOT_API_URL).toBe(getLocalApiUrl(config.api.host, config.api.port));

    await endRun();
  });

  // The child counts this API's environment as set in the shell, over the file it reads itself.
  it('hands the run the settings file as it stands, a hand edit since the API started included', async () => {
    const jobSites = ['// edited by hand', 'https://hand.example/jobs'];
    fs.writeFileSync(settingsFile, JSON.stringify({ JOB_SITES: jobSites }));
    try {
      await json('POST', '/api/fetch/run');
    } finally {
      fs.rmSync(settingsFile, { force: true });
    }

    const [, , options] = spawned.args[spawned.args.length - 1] as [
      string,
      string[],
      { env: NodeJS.ProcessEnv },
    ];
    expect(options.env.JOB_SITES).toBe(jobSites.join('\n'));

    await endRun();
  });

  it('refuses a second run while one is in flight', async () => {
    await json('POST', '/api/fetch/run');
    const before = spawned.args.length;

    const second = await json('POST', '/api/fetch/run');
    expect(second.status).toBe(409);
    expect(spawned.args.length).toBe(before);

    await endRun();
  });

  it('collects both streams, and pages them from the caller cursor', async () => {
    await json('POST', '/api/fetch/run');
    latest().stdout.push('[fetch] Checking: example\n');
    latest().stderr.push('[fetch] site failed\n');
    await settle();

    const first = await read();
    expect(first.lines).toEqual([
      '[run] started (pid 4242)',
      '[fetch] Checking: example',
      '[fetch] site failed',
    ]);

    // A caller that already holds those three is told only what came after.
    latest().stdout.push('[fetch] done\n');
    await settle();
    expect((await read()).lines).toEqual(['[fetch] done']);

    await endRun();
  });

  it('reports how a run ended, and gives the next one its own id and log', async () => {
    await json('POST', '/api/fetch/run');
    latest().stdout.push('[fetch] from the first run\n');
    await settle();
    const first = await read();
    expect(first.exitCode).toBeNull();
    const held = at.since;

    await endRun(1);
    const ended = await read();
    expect(ended.runId).toBe(first.runId);
    expect(ended.outcome).toBe('failed');
    expect(ended.exitCode).toBe(1);
    expect(ended.from).toBe(held);
    expect(ended.lines).toEqual(['[run] failed (exit 1)']);

    // The next run is a new record, not more of the same log.
    await json('POST', '/api/fetch/run');
    const second = await read();
    expect(second.runId).toBe((first.runId ?? 0) + 1);
    expect(second.outcome).toBe('running');
    expect(second.exitCode).toBeNull();
    // Indexed within its own run, so it starts at 0 however long the last was.
    expect(second.from).toBe(0);
    expect(second.lines).toEqual(['[run] started (pid 4242)']);

    await endRun();
  });

  // A cursor is an index into one run's lines, so carrying it into the next run
  // would skip that run's opening lines. The runId is what catches it.
  it('answers a cursor from an ended run at the new run head', async () => {
    await json('POST', '/api/fetch/run');
    latest().stdout.push('[fetch] one\n');
    latest().stdout.push('[fetch] two\n');
    await settle();
    const stale = await read();
    expect(stale.lines.length).toBe(3);
    await endRun();

    await json('POST', '/api/fetch/run');
    const carried = (await json('GET', `/api/fetch/run?runId=${stale.runId}&since=3`))
      .json as FetchRunState;
    expect(carried.from).toBe(0);
    expect(carried.lines).toEqual(['[run] started (pid 4242)']);

    await read();
    await endRun();
  });

  it('streams output to a reader that joins mid-run, from that reader own cursor', async () => {
    await json('POST', '/api/fetch/run');
    await read(); // the start line is already held, so the stream must not resend it

    const { frames, seen } = await readLog(query(), 2, async () => {
      latest().stdout.push('[fetch] Checking: example\n');
      latest().stdout.push('[fetch] done\n');
    });

    // The backlog frame opens the stream even with nothing to say, so the
    // dashboard knows a run is in flight before a single line arrives.
    expect(frames[0]).toMatchObject({ outcome: 'running', lines: [] });
    expect(seen).toEqual(['[fetch] Checking: example', '[fetch] done']);

    await endRun();
  });

  it('refuses a log socket whose cursor is not a line number', async () => {
    const socketBase = base.replace(/^http/, 'ws');
    expect(await connect(`${socketBase}/api/fetch/log?since=abc`, base)).toEqual({ refused: 400 });
  });

  it('asks killProcessTree to end the run', async () => {
    await json('POST', '/api/fetch/run');

    expect((await json('DELETE', '/api/fetch/run')).status).toBe(202);
    expect(killProcessTree).toHaveBeenLastCalledWith(4242);

    latest().emit('close', null, 'SIGTERM');
    await settle();
    const stopped = await read();
    expect(stopped.outcome).toBe('stopped');
    expect(stopped.lines.at(-1)).toBe('[run] stopped (SIGTERM)');
  });

  // taskkill ends a Windows run with exit 1, so what the API sees for a stop
  // there is an ordinary non-zero exit. Read as a failure, every Stop would
  // report one.
  it('reads a stop someone asked for as a stop, not as a failed run', async () => {
    await json('POST', '/api/fetch/run');
    await json('DELETE', '/api/fetch/run');

    latest().emit('close', 1, null);
    await settle();
    const stopped = await read();
    expect(stopped.outcome).toBe('stopped');
    // The code stays what the process reported; `outcome` is what says how to read it.
    expect(stopped.exitCode).toBe(1);
    expect(stopped.lines.at(-1)).toBe('[run] stopped (exit 1)');
  });

  // A run the API stops dies before it can report its end, so the links it listed stayed
  // claimed six hours, and the Run pressed after a model outage skipped every one of them.
  it('frees the links a run claimed once it ends unreported, as its own end would', async () => {
    const url = 'https://example.com/jobs/77';
    const claim = async () => {
      const res = await fetch(`${base}/api/links`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ urls: [url] }),
      });
      return ((await res.json()) as { unseen: string[] }).unseen;
    };
    await json('POST', '/api/fetch/run');
    expect(await claim()).toEqual([url]);
    expect(await claim()).toEqual([]);
    onFetchState.mockClear();

    await json('DELETE', '/api/fetch/run');
    latest().emit('close', null, 'SIGTERM');
    await settle();

    expect(await claim()).toEqual([url]);
    expect(onFetchState).toHaveBeenCalledWith({ active: false, walls: [] });
  });

  it('answers a second Stop while the first is still ending, without stopping twice', async () => {
    // The second kill fails the way a half-gone tree does.
    vi.mocked(killProcessTree)
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('no process 4242');
      });
    await json('POST', '/api/fetch/run');
    const calls = vi.mocked(killProcessTree).mock.calls.length;

    expect((await json('DELETE', '/api/fetch/run')).status).toBe(202);
    expect((await json('DELETE', '/api/fetch/run')).status).toBe(202);
    expect(vi.mocked(killProcessTree).mock.calls.length).toBe(calls + 1);

    latest().emit('close', 1, null);
    await settle();
    expect((await read()).outcome).toBe('stopped');
  });

  it('still reports a run that failed on its own', async () => {
    await json('POST', '/api/fetch/run');
    await endRun(1);
    const failed = await read();
    expect(failed.outcome).toBe('failed');
    expect(failed.exitCode).toBe(1);
    expect(failed.lines.at(-1)).toBe('[run] failed (exit 1)');
  });

  it('has nothing to stop when nothing is running', async () => {
    expect((await json('DELETE', '/api/fetch/run')).status).toBe(409);
  });

  it('starts no run for a request that could be cross-site', async () => {
    const before = spawned.args.length;
    // text/plain is what a form POST from another origin can send without a
    // preflight; JSON is what the browser refuses to send it without one.
    const driveBy = await call('POST', '/api/fetch/run', { 'content-type': 'text/plain' });
    expect(driveBy.status).toBe(415);
    expect(spawned.args.length).toBe(before);
  });
});

describe('run ids across API processes', () => {
  // A tab keeps its log cursor across an API restart. A new process numbering its runs from 1
  // again matched that cursor, and the new run's opening lines were skipped.
  it('gives no run an id that a cursor from an earlier process could name', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000_000);
      vi.resetModules();
      const earlier = await import('#src/fetch-run.js');
      earlier.startFetchRun();
      latest().stdout.push('one\ntwo\nthree\n');
      await settle();
      const held = earlier.readFetchRun();
      latest().emit('close', 0, null);
      await settle();

      vi.setSystemTime(1_060_000);
      vi.resetModules();
      const restarted = await import('#src/fetch-run.js');
      restarted.startFetchRun();
      latest().stdout.push('fresh\n');
      await settle();
      const resumed = restarted.readFetchRun({
        runId: held.runId ?? undefined,
        since: held.from + held.lines.length,
      });
      expect(resumed.lines).toEqual(['[run] started (pid 4242)', 'fresh']);
      latest().emit('close', 0, null);
      await settle();
    } finally {
      vi.useRealTimers();
    }
  });
});
