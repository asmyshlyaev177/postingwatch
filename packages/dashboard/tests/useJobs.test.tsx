// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import {
  mockAllIsIntersecting,
  resetIntersectionMocking,
  setupIntersectionMocking,
} from 'react-intersection-observer/test-utils';
import React from 'react';

const fetchJobs = vi.fn();
const subscribers: Array<(event: JobEvent) => void> = [];
vi.mock('#src/api.js', () => ({
  fetchJobs: (...args: unknown[]) => fetchJobs(...args) as unknown,
  fetchCounts: vi.fn().mockResolvedValue({}),
  fetchHealth: vi.fn().mockResolvedValue({ ok: true, degraded: [], threshold: 3, maxAgeDays: 7 }),
  subscribe: (onEvent: (event: JobEvent) => void) => {
    subscribers.push(onEvent);
    return () => subscribers.splice(subscribers.indexOf(onEvent), 1);
  },
}));

import type { Job, JobEvent } from '#src/api.js';
import type { Filter } from '#src/hooks/useDashboardState.js';
import { useJobList, useJobStream } from '#src/hooks/useJobs.js';

const PAGE = 5;

const job = (id: number, over: Partial<Job> = {}): Job => ({
  id,
  status: 'passed',
  reason: null,
  site: 'example',
  url: `https://example.com/${id}`,
  urls: [`https://example.com/${id}`],
  title: `job ${id}`,
  company: null,
  posted: null,
  locations: null,
  createdAt: 1_000_000,
  classifiedAt: null,
  ghost: null,
  ...over,
});

/** The API's own keyset paging over a fixed record: newest first, `before` exclusive. */
function serve(record: Job[]) {
  return ({ before }: { before?: number }) => {
    const rest = before === undefined ? record : record.filter((j) => j.id < before);
    const items = rest.slice(0, PAGE);
    return Promise.resolve({ items, next: items.length === PAGE ? items[PAGE - 1].id : null });
  };
}

const descending = (from: number, count: number): Job[] =>
  Array.from({ length: count }, (_, i) => job(from - i));

type ListState = ReturnType<typeof useJobList>;

/**
 * The sentinel has to be a real element: `useInView` observes what its ref is
 * attached to, and an unattached one is never in view.
 */
function renderList({ stream = false, filter = 'all' as Filter } = {}): () => ListState {
  const query = { filter, q: '', days: undefined };
  let latest: ListState | undefined;
  function List() {
    if (stream) useJobStream(query.q);
    const state = useJobList(query);
    latest = state;
    return React.createElement('div', { ref: state.sentinelRef });
  }
  // One client for the whole render: built inside a wrapper component it would
  // be rebuilt on every render, throwing the pages away as they arrive.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(React.createElement(QueryClientProvider, { client }, React.createElement(List)));
  return () => latest!;
}
const push = (event: JobEvent) => subscribers.forEach((fn) => fn(event));

// Explicit: the package self-installs its mock only when vitest runs with globals.
beforeEach(() => {
  setupIntersectionMocking(vi.fn);
  fetchJobs.mockReset();
  subscribers.length = 0;
});

// Both are explicit for the same reason: without vitest globals neither
// library registers its own afterEach, so a mounted tree outlives its test.
afterEach(() => {
  cleanup();
  resetIntersectionMocking();
});

describe('the job list', () => {
  it('pages to the end while the sentinel stays in view', async () => {
    fetchJobs.mockImplementation(serve(descending(12, 12)));
    const list = renderList();

    await waitFor(() => expect(list().items).toHaveLength(PAGE));
    mockAllIsIntersecting(true);
    await waitFor(() => expect(list().hasNextPage).toBe(false));

    expect(list().items.map((j) => j.id)).toEqual(descending(12, 12).map((j) => j.id));
  });

  it('asks for each page by the id of the oldest row, never by a row count', async () => {
    fetchJobs.mockImplementation(serve(descending(12, 12)));
    const list = renderList();

    await waitFor(() => expect(list().items).toHaveLength(PAGE));
    mockAllIsIntersecting(true);
    await waitFor(() => expect(list().hasNextPage).toBe(false));

    expect(fetchJobs.mock.calls.map(([args]) => (args as { before?: number }).before)).toEqual([
      undefined,
      8,
      3,
    ]);
  });

  // The reported break: rows streaming in used to stall the sentinel and shift
  // the pages under it, so the list stopped loading or repeated itself.
  it('keeps paging correctly while new rows arrive between pages', async () => {
    const record = descending(12, 12);
    fetchJobs.mockImplementation(serve(record));
    const list = renderList({ stream: true });

    await waitFor(() => expect(list().items).toHaveLength(PAGE));

    // Three postings land while the first page is on screen, as a fetch run does.
    for (const id of [13, 14, 15]) push({ type: 'upsert', job: job(id) });
    await waitFor(() => expect(list().items).toHaveLength(PAGE + 3));

    mockAllIsIntersecting(true);
    await waitFor(() => expect(list().hasNextPage).toBe(false));

    const ids = list().items.map((j) => j.id);
    expect(ids).toEqual([15, 14, 13, ...record.map((j) => j.id)]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('asks for likely ghosts, not for a status, on the ghost tab', async () => {
    fetchJobs.mockImplementation(serve([job(3, { ghost: { verdict: 'ghost', signals: [] } })]));
    const list = renderList({ filter: 'ghost' });

    await waitFor(() => expect(list().items).toHaveLength(1));
    expect(fetchJobs).toHaveBeenCalledWith(expect.objectContaining({ status: [], ghost: true }));
  });

  it('reports the error instead of an empty list when the API is down', async () => {
    fetchJobs.mockRejectedValue(new Error('HTTP 500'));
    const list = renderList();

    await waitFor(() => expect(list().error).toBeInstanceOf(Error));
    expect(list().error?.message).toBe('HTTP 500');
  });
});
