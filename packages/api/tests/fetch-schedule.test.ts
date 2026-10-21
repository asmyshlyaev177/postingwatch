import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.SETTINGS_FILE = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-schedule-${process.pid}.jsonc`;
});

vi.mock('@postingwatch/core/debug', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: (_s: string, fn: () => unknown) => fn(),
  newRunId: () => 'run',
}));
vi.mock('@postingwatch/core/health/site-health', () => ({ degradedSites: () => [] }));

// No real fetcher: a run drives a browser, spends LLM credit and messages Telegram. The fake
// stays in flight until a test closes it, which is what a tick has to find busy.
const spawned = vi.hoisted(() => ({
  children: [] as { emit(e: string, ...a: unknown[]): void }[],
}));

vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events');
  const { Readable } = await import('node:stream');
  class Child extends EventEmitter {
    pid = 4242;
    stdout = new Readable({ read() {} });
    stderr = new Readable({ read() {} });
  }
  return {
    spawn: vi.fn(() => {
      const child = new Child();
      spawned.children.push(child);
      return child;
    }),
  };
});

import fs from 'node:fs';
import { settingsFile } from '@postingwatch/core/config';
import { closeDb, openDb } from '@postingwatch/core/db';
import { log } from '@postingwatch/core/debug';
import { writeSettings } from '@postingwatch/core/settings';
import { readFetchRun } from '#src/fetch-run.js';
import { armFetchSchedule, readFetchSchedule, stopFetchSchedule } from '#src/fetch-schedule.js';
import { createApp } from '#src/server.js';
import type { App } from '#src/server.js';

let app: App;
const onFetchState = vi.fn();

/** Saves the schedule as the dashboard would, then arms it as the API does after a save. */
function schedule(everyMinutes: number, enabled = true) {
  writeSettings({ fetchEveryMinutes: everyMinutes, fetchScheduleEnabled: enabled });
  return armFetchSchedule(app.startFetchRun);
}

const runLog = (): string[] => readFetchRun().lines;
const NOW = new Date(2026, 9, 20, 10, 59, 0).getTime();
const MIN = 60_000;

beforeAll(() => {
  openDb(':memory:');
  app = createApp({ onFetchState });
});

afterAll(() => {
  closeDb();
  fs.rmSync(settingsFile, { force: true });
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  spawned.children.length = 0;
  vi.mocked(log).mockClear();
  onFetchState.mockClear();
});

afterEach(async () => {
  stopFetchSchedule();
  // Each test ends where it found the API: no run in flight.
  for (const child of spawned.children) child.emit('close', 0, null);
  await vi.advanceTimersByTimeAsync(10);
  vi.useRealTimers();
});

describe('the fetch schedule', () => {
  it('starts a run each interval, counted from arming, and says in its log who started it', async () => {
    schedule(15);
    await vi.advanceTimersByTimeAsync(15 * MIN - 1_000);
    expect(spawned.children).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(spawned.children).toHaveLength(1);
    expect(readFetchRun().outcome).toBe('running');
    expect(runLog().some((line) => line.startsWith('[schedule] started'))).toBe(true);

    spawned.children[0].emit('close', 0, null);
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(spawned.children).toHaveLength(2);
  });

  it('reports the run it started as ended, as the Run button does', async () => {
    schedule(15);
    await vi.advanceTimersByTimeAsync(15 * MIN);
    spawned.children[0].emit('close', 0, null);
    await vi.advanceTimersByTimeAsync(10);
    expect(onFetchState).toHaveBeenCalledWith({ active: false, walls: [] });
  });

  it('starts nothing at a tick while a run is in flight, logs the skip and keeps ticking', async () => {
    schedule(15);
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(spawned.children).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(spawned.children).toHaveLength(1);
    expect(log).toHaveBeenCalledWith('[schedule] skipped: a run is in flight');
    expect(runLog()).toContain('[schedule] skipped: a run is in flight');
    expect(readFetchSchedule().nextRunAt).toBe(NOW + 45 * MIN);
  });

  it('fires nothing while paused', async () => {
    const state = schedule(15, false);
    expect(state).toEqual({ everyMinutes: 15, enabled: false, nextRunAt: null });
    await vi.advanceTimersByTimeAsync(2 * 60 * MIN);
    expect(spawned.children).toHaveLength(0);
  });

  it('restarts the count when re-armed', async () => {
    schedule(60);
    await vi.advanceTimersByTimeAsync(50 * MIN);
    schedule(60);
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(spawned.children).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(40 * MIN);
    expect(spawned.children).toHaveLength(1);
  });

  it('reads the pending tick as the next run', async () => {
    const state = schedule(90);
    expect(state).toEqual({ everyMinutes: 90, enabled: true, nextRunAt: NOW + 90 * MIN });
    expect(readFetchSchedule()).toEqual(state);
    await vi.advanceTimersByTimeAsync(90 * MIN);
    expect(readFetchSchedule().nextRunAt).toBe(NOW + 180 * MIN);
  });
});
