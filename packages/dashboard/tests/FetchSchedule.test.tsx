// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type { FetchSchedule as Schedule } from '@postingwatch/api/contract';

// The control reads one route and writes one; nothing else of the API.
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('#src/api.js', () => ({
  getFetchSchedule: api.get,
  putFetchSchedule: api.put,
}));

import { FetchSchedule } from '#src/components/FetchSchedule.js';

const PAUSED: Schedule = { everyMinutes: 60, enabled: false, nextRunAt: null };
const NEXT = new Date(2026, 9, 20, 11, 5, 0).getTime();
/** Past the field's save delay, so a debounced save has gone out if it was ever going to. */
const SETTLE_MS = 1_000;

const group = () => screen.getByRole('group', { name: 'Run every' });
const hours = () => screen.getByRole('spinbutton', { name: 'Hours' });
const minutes = () => screen.getByRole('spinbutton', { name: 'Minutes' });
const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

async function renderStored(stored: Schedule = PAUSED) {
  api.get.mockResolvedValue(stored);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <FetchSchedule outcome={null} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  await screen.findByRole('button', { name: stored.enabled ? 'Pause schedule' : 'Start schedule' });
}

beforeEach(() => {
  api.put.mockImplementation(async (update: { everyMinutes: number; enabled: boolean }) => ({
    ...update,
    nextRunAt: update.enabled ? NEXT : null,
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the fetch schedule control', () => {
  it('shows the stored interval, paused', async () => {
    await renderStored();
    expect(group().textContent).toBe('01:00');
    expect(screen.getByRole('button', { name: 'Start schedule' }).title).toBe('Paused');
  });

  it('starts the schedule with the interval in the field, and then offers the pause', async () => {
    await renderStored();
    fireEvent.click(screen.getByRole('button', { name: 'Start schedule' }));

    await waitFor(() => expect(api.put).toHaveBeenCalledWith({ everyMinutes: 60, enabled: true }));
    const pause = await screen.findByRole('button', { name: 'Pause schedule' });
    const at = new Date(NEXT).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    expect(pause.title).toBe(`Next run ${at}`);
  });

  it('saves a change once, after the steps stop, keeping the schedule as it was', async () => {
    await renderStored({ ...PAUSED, enabled: true, nextRunAt: NEXT });
    fireEvent.keyDown(hours(), { key: 'ArrowUp' });
    fireEvent.keyDown(minutes(), { key: 'ArrowUp' });
    expect(api.put).not.toHaveBeenCalled();

    await settle();
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenCalledWith({ everyMinutes: 125, enabled: true });
  });

  it('saves at once on Enter', async () => {
    await renderStored();
    fireEvent.keyDown(hours(), { key: 'ArrowUp' });
    fireEvent.keyDown(hours(), { key: 'Enter' });
    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith({ everyMinutes: 120, enabled: false }),
    );
  });

  it('sends nothing for a change that came back to the stored value', async () => {
    await renderStored();
    fireEvent.keyDown(hours(), { key: 'ArrowUp' });
    fireEvent.keyDown(hours(), { key: 'ArrowDown' });
    fireEvent.blur(hours());
    await settle();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('saves a typed interval under the floor as the floor, once', async () => {
    await renderStored();
    hours().focus();
    fireEvent.keyDown(hours(), { key: '0' });
    fireEvent.keyDown(hours(), { key: '0' });
    fireEvent.keyDown(minutes(), { key: 'Enter' });

    await waitFor(() => expect(api.put).toHaveBeenCalledWith({ everyMinutes: 15, enabled: false }));
    await waitFor(() => expect(group().textContent).toBe('00:15'));
    await settle();
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  it('starts with a just-changed interval in one press', async () => {
    await renderStored();
    hours().focus();
    fireEvent.keyDown(hours(), { key: 'ArrowUp' });
    const start = screen.getByRole('button', { name: 'Start schedule' });
    // A press that moved focus off the field would save there first, disable the button while
    // that save is pending, and the click would land on nothing.
    expect(fireEvent.mouseDown(start)).toBe(false);
    fireEvent.click(start);

    await waitFor(() => expect(api.put).toHaveBeenCalledWith({ everyMinutes: 120, enabled: true }));
    await settle();
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  it('marks the field and names the problem when the API refuses the save', async () => {
    await renderStored();
    api.put.mockRejectedValue(new Error('everyMinutes: Too big'));
    fireEvent.keyDown(hours(), { key: 'ArrowUp' });
    fireEvent.keyDown(hours(), { key: 'Enter' });

    await waitFor(() => expect(group().title).toBe('everyMinutes: Too big'));
    expect(group().getAttribute('aria-invalid')).toBe('true');
    // What was set stays, so it can be corrected rather than set again.
    expect(group().textContent).toBe('02:00');
  });
});
