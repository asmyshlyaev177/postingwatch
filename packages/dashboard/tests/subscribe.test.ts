import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { subscribe, subscribeRun } from '#src/api.js';
import type { FetchRunState, RunCursor } from '#src/api.js';

/** The browser's WebSocket as the test drives it: opened, pushed to, dropped by a restarting API. */
class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  binaryType = 'blob';

  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
  }

  send() {}

  close() {
    this.readyState = FakeSocket.CLOSED;
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event('open'));
  }

  push(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
  }

  /** What an API restart does to every open socket. */
  drop() {
    this.readyState = FakeSocket.CLOSED;
    this.dispatchEvent(Object.assign(new Event('close'), { code: 1006, reason: '' }));
  }
}

/** The socket library dials on a timer, even the first time. */
const dial = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the job event stream', () => {
  it('hands on each event, and says which opening is the first', async () => {
    const onEvent = vi.fn();
    const onOpen = vi.fn();
    subscribe(onEvent, onOpen);
    await dial();
    expect(FakeSocket.all.map((s) => s.url)).toEqual(['/api/events']);

    FakeSocket.all[0].open();
    FakeSocket.all[0].push({ type: 'remove', id: 7 });
    expect(onEvent.mock.calls).toEqual([[{ type: 'remove', id: 7 }]]);
    expect(onOpen.mock.calls).toEqual([[false]]);
  });

  it('opens again after the API dropped it, and says it is a reopening', async () => {
    const onOpen = vi.fn();
    subscribe(() => {}, onOpen);
    await dial();
    FakeSocket.all[0].open();

    FakeSocket.all[0].drop();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1].open();
    expect(onOpen.mock.calls).toEqual([[false], [true]]);
  });

  it('opens nothing more once it is closed', async () => {
    const close = subscribe(
      () => {},
      () => {},
    );
    await dial();
    FakeSocket.all[0].open();
    FakeSocket.all[0].drop();
    close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe('the run log stream', () => {
  const state: FetchRunState = {
    runId: 3,
    outcome: 'running',
    startedAt: 1,
    endedAt: null,
    exitCode: null,
    from: 10,
    lines: ['a', 'b'],
  };

  it('reopens from the cursor the reader holds then, not the one it opened with', async () => {
    let cursor: RunCursor = { runId: null, since: 0 };
    const onState = vi.fn();
    subscribeRun(() => cursor, onState);
    await dial();
    expect(FakeSocket.all[0].url).toBe('/api/fetch/log?since=0');

    FakeSocket.all[0].open();
    FakeSocket.all[0].push(state);
    expect(onState.mock.calls).toEqual([[state]]);
    cursor = { runId: 3, since: 12 };

    FakeSocket.all[0].drop();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(FakeSocket.all[1].url).toBe('/api/fetch/log?since=12&runId=3');
  });
});
