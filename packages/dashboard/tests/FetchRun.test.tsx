// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render as renderUi, screen } from '@testing-library/react';
import React from 'react';
import type { FetchRunState } from '@postingwatch/api/contract';

// The component reads one stream and two verbs; nothing else of the API.
const api = vi.hoisted(() => ({
  cursor: null as (() => unknown) | null,
  push: null as ((state: unknown) => void) | null,
  start: vi.fn(),
  stop: vi.fn(),
}));

vi.mock('#src/api.js', () => ({
  subscribeRun: (cursor: () => unknown, onState: (state: unknown) => void) => {
    api.cursor = cursor;
    api.push = onState;
    return () => {
      api.push = null;
    };
  },
  startFetchRun: api.start,
  stopFetchRun: api.stop,
  // The schedule beside Run has its own test (FetchSchedule.test.tsx).
  getFetchSchedule: () => Promise.resolve({ everyMinutes: 60, enabled: false, nextRunAt: null }),
  putFetchSchedule: vi.fn(),
}));

import { FetchRun } from '#src/components/FetchRun.js';

const render = (ui: React.ReactElement) =>
  renderUi(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

const RUNNING: FetchRunState = {
  runId: 1,
  outcome: 'running',
  startedAt: 1_700_000_000_000,
  endedAt: null,
  exitCode: null,
  from: 0,
  lines: [],
};

const frame = (over: Partial<FetchRunState> = {}): FetchRunState => ({ ...RUNNING, ...over });

/** What the stream would deliver, as the API delivers it. */
const stream = (state: FetchRunState) => act(() => api.push?.(state));

const openLog = () => fireEvent.click(screen.getByRole('button', { name: /Log/ }));

const logText = (): string =>
  screen.getByRole('dialog', { name: 'Fetch run output' }).querySelector('pre')?.textContent ?? '';

beforeEach(() => {
  api.start.mockResolvedValue(frame({ lines: ['[run] started'] }));
  api.stop.mockResolvedValue(frame({ outcome: 'stopped', exitCode: 1 }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the run control', () => {
  it('shows the output the stream pushes, newest last', async () => {
    render(<FetchRun />);
    await stream(frame({ from: 0, lines: ['[fetch] Checking: example'] }));
    await stream(frame({ from: 1, lines: ['[fetch] done'] }));

    openLog();
    expect(logText()).toBe('[fetch] Checking: example\n[fetch] done');
    expect(screen.getByText('2 lines')).toBeTruthy();
  });

  // A stream that reopens asks from what is held, rather than for the whole run again.
  it('reopens the stream from the lines it holds', async () => {
    render(<FetchRun />);
    expect(api.cursor?.()).toEqual({ runId: null, since: 0 });
    await stream(frame({ from: 0, lines: ['[fetch] one', '[fetch] two'] }));
    expect(api.cursor?.()).toEqual({ runId: 1, since: 2 });
  });

  // Run answers the log from the cursor, and the stream pushes from the same cursor,
  // so a frame has to be safe to apply twice.
  it('holds one copy of a line both the Run answer and the stream carried', async () => {
    api.start.mockResolvedValue(frame({ from: 0, lines: ['[run] started', '[fetch] one'] }));
    render(<FetchRun />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Run' })));
    await stream(frame({ from: 0, lines: ['[run] started', '[fetch] one', '[fetch] two'] }));

    openLog();
    expect(logText()).toBe('[run] started\n[fetch] one\n[fetch] two');
  });

  // A panel positioned in the page lost to the list's sticky table header; a
  // modal dialog renders in the top layer, where nothing on the page reaches it.
  it('opens the log as a modal and closes it again', async () => {
    render(<FetchRun />);
    await stream(frame({ from: 0, lines: ['[fetch] one'] }));

    openLog();
    expect(screen.getByRole('dialog', { name: 'Fetch run output' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Close the run output' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // Each run is its own record on the API, with its own log and its own line
  // numbering, so the held lines belong to a run nobody is looking at.
  it('replaces the log when a new run starts, rather than extending it', async () => {
    render(<FetchRun />);
    await stream(frame({ from: 0, lines: ['[fetch] the first run'] }));
    await stream(
      frame({ outcome: 'finished', exitCode: 0, from: 1, lines: ['[run] finished (exit 0)'] }),
    );

    // A new run numbers its lines from 0 again; only the runId says which it is.
    await stream(frame({ runId: 2, from: 0, lines: ['[run] started'] }));

    openLog();
    expect(logText()).toBe('[run] started');
    expect(screen.getByText('1 line')).toBeTruthy();
  });

  it('filters the output to the lines that match, and says how many', async () => {
    render(<FetchRun />);
    await stream(
      frame({ from: 0, lines: ['[fetch] Checking: remoteok', '[fetch] Checking: weworkremotely'] }),
    );

    openLog();
    fireEvent.change(screen.getByLabelText('Filter the run output'), {
      target: { value: 'weworkremotely' },
    });

    expect(logText()).toBe('[fetch] Checking: weworkremotely');
    expect(screen.getByText('1 of 2 lines')).toBeTruthy();
  });

  // A word keeps the status one width, so Run holds its place; the last line, which
  // carries the pid and the exit code, is the word's tooltip.
  it('says how the last run ended in a word, with its last line behind it', async () => {
    render(<FetchRun />);
    const ended = {
      finished: ['done', '[run] finished (exit 0)'],
      stopped: ['canceled', '[run] stopped (pid 42, exit 1)'],
      failed: ['failed', '[run] failed (exit 2)'],
    } as const;
    // Each its own run: within one, a frame from the same cursor is a replay, and dropped.
    for (const [i, [outcome, [word, line]]] of Object.entries(ended).entries()) {
      const runId = i + 1;
      await stream(
        frame({ runId, outcome: outcome as keyof typeof ended, exitCode: 0, lines: [line] }),
      );
      expect(screen.getByText(word).getAttribute('title')).toBe(line);
    }
  });

  // Log appears with the first line; to the left of Run, it moves nothing Run sits by.
  it('puts Log before Run and the schedule after it', async () => {
    render(<FetchRun />);
    await stream(frame({ outcome: 'finished', exitCode: 0, lines: ['[run] finished (exit 0)'] }));
    const names = screen
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.textContent?.trim());
    expect(names).toEqual(['Log', 'Run', 'Start schedule']);
  });

  it('offers Run while idle and Stop while a run is in flight', async () => {
    render(<FetchRun />);
    await stream(frame({ outcome: 'finished', exitCode: 0, lines: ['[run] finished (exit 0)'] }));
    expect(screen.getByRole('button', { name: 'Run' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(api.start).toHaveBeenCalledOnce();

    await stream(frame({ runId: 2, lines: ['[run] started'] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(api.stop).toHaveBeenCalledOnce();
  });
});
