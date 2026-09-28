import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { subscribe } from '#src/api.js';

/** The browser's EventSource as the test drives it: opened, dropped, given up on. */
class FakeSource {
  static readonly CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 0;
  isClosed = false;
  onmessage: ((message: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeSource.all.push(this);
  }

  close() {
    this.isClosed = true;
    this.readyState = FakeSource.CLOSED;
  }

  open() {
    this.readyState = 1;
    this.onopen?.();
  }

  /** What a 5xx from the dashboard's proxy does: the browser stops retrying. */
  fail() {
    this.readyState = FakeSource.CLOSED;
    this.onerror?.();
  }

  /** A dropped connection, which the browser retries by itself. */
  drop() {
    this.readyState = 0;
    this.onerror?.();
  }
}

beforeEach(() => {
  FakeSource.all = [];
  vi.stubGlobal('EventSource', FakeSource);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the job event stream', () => {
  it('opens again once the API ended it for good, and says it is a reopening', () => {
    const onOpen = vi.fn();
    subscribe(() => {}, onOpen);
    FakeSource.all[0].open();
    expect(onOpen.mock.calls).toEqual([[false]]);

    FakeSource.all[0].fail();
    vi.advanceTimersByTime(3_000);
    expect(FakeSource.all).toHaveLength(2);
    FakeSource.all[1].open();
    expect(onOpen.mock.calls).toEqual([[false], [true]]);
  });

  it('leaves a dropped connection to the browser, and says when it is back', () => {
    const onOpen = vi.fn();
    subscribe(() => {}, onOpen);
    FakeSource.all[0].open();
    FakeSource.all[0].drop();
    vi.advanceTimersByTime(10_000);
    expect(FakeSource.all).toHaveLength(1);

    FakeSource.all[0].open();
    expect(onOpen.mock.calls).toEqual([[false], [true]]);
  });

  it('opens nothing more once it is closed', () => {
    const close = subscribe(
      () => {},
      () => {},
    );
    FakeSource.all[0].fail();
    close();
    vi.advanceTimersByTime(10_000);
    expect(FakeSource.all).toHaveLength(1);
    expect(FakeSource.all[0].isClosed).toBe(true);
  });
});
