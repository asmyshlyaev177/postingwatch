// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import {
  resetIntersectionMocking,
  setupIntersectionMocking,
} from 'react-intersection-observer/test-utils';
import React from 'react';

const api = vi.hoisted(() => ({
  fetchJobs: vi.fn(),
  fetchCounts: vi.fn(),
  fetchHealth: vi.fn(),
  fetchSiteHealth: vi.fn(),
}));
vi.mock('#src/api.js', () => api);

import { useHealth, useJobCounts, useJobList, useSiteHealth } from '#src/hooks/useJobs.js';
import { createQueryClient, trackWindowFocus } from '#src/query-client.js';

/** What the list page keeps on screen: the list, its tab counts, the banner's health, site health. */
function Dashboard() {
  useJobList({ filter: 'all', q: '', days: undefined });
  useJobCounts('', undefined);
  useHealth();
  useSiteHealth(undefined);
  return null;
}

let hasFocus = true;
let visibility: DocumentVisibilityState = 'visible';

/** How many times each of the four has been asked for, in the order above. */
const calls = () =>
  [api.fetchJobs, api.fetchCounts, api.fetchHealth, api.fetchSiteHealth].map(
    (fetcher) => fetcher.mock.calls.length,
  );
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  setupIntersectionMocking(vi.fn);
  api.fetchJobs.mockResolvedValue({ items: [], next: null });
  api.fetchCounts.mockResolvedValue({});
  api.fetchHealth.mockResolvedValue({ ok: true, degraded: [], threshold: 2, maxAgeDays: 3 });
  api.fetchSiteHealth.mockResolvedValue([]);
  vi.spyOn(document, 'hasFocus').mockImplementation(() => hasFocus);
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  trackWindowFocus();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  resetIntersectionMocking();
  hasFocus = true;
  visibility = 'visible';
});

async function mount() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <Dashboard />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(calls()).toEqual([1, 1, 1, 1]));
}

function report(target: EventTarget, type: string, state: { focus?: boolean; visible?: boolean }) {
  if (state.focus !== undefined) hasFocus = state.focus;
  if (state.visible !== undefined) visibility = state.visible ? 'visible' : 'hidden';
  target.dispatchEvent(new Event(type));
}

describe('coming back to the dashboard', () => {
  // The dashboard beside a terminal on a tiling WM: the tab never turns hidden,
  // so visibility alone never said the reader came back.
  it('refetches everything on screen once the window gets the focus back, fresh or not', async () => {
    await mount();
    report(window, 'blur', { focus: false });
    await settle();
    expect(calls()).toEqual([1, 1, 1, 1]);

    report(window, 'focus', { focus: true });
    await waitFor(() => expect(calls()).toEqual([2, 2, 2, 2]));
  });

  it('refetches once for a hidden tab brought back, and not while it is only on screen', async () => {
    await mount();
    report(document, 'visibilitychange', { visible: false, focus: false });
    report(document, 'visibilitychange', { visible: true });
    await settle();
    expect(calls()).toEqual([1, 1, 1, 1]);

    // A browser reports the return twice, as a focus and as a visibility change.
    report(window, 'focus', { focus: true });
    report(document, 'visibilitychange', { visible: true });
    await waitFor(() => expect(calls()).toEqual([2, 2, 2, 2]));
    await settle();
    expect(calls()).toEqual([2, 2, 2, 2]);
  });

  it('refetches nothing on a focus event when the focus was never lost', async () => {
    await mount();
    report(window, 'focus', { focus: true });
    await settle();
    expect(calls()).toEqual([1, 1, 1, 1]);
  });
});
