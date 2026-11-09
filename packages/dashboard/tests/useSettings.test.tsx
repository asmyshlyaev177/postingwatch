// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import React from 'react';

const fetchSettings = vi.fn();
const fetchOptions = vi.fn();
const saveSettings = vi.fn();
vi.mock('#src/api.js', () => ({
  fetchSettings: () => fetchSettings() as unknown,
  fetchOptions: () => fetchOptions() as unknown,
  saveSettings: (...args: unknown[]) => saveSettings(...args) as unknown,
}));

import type { Health } from '#src/api.js';
import { useSaveSettings, useSettings, useSettingsOptions } from '#src/hooks/useSettings.js';

const VIEW = { maxAgeDays: 7, jobSites: 'https://a.example', secretsSet: {} };
const OPTIONS = { languages: ['English'], locations: [], companies: [] };
const HEALTH: Health = {
  ok: true,
  starting: false,
  degraded: [],
  threshold: 3,
  maxAgeDays: 7,
  modelOutage: null,
  needsSetup: true,
};

let client: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(QueryClientProvider, { client }, children);

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fetchSettings.mockReset().mockResolvedValue(VIEW);
  fetchOptions.mockReset().mockResolvedValue(OPTIONS);
  saveSettings.mockReset().mockResolvedValue({ ...VIEW, maxAgeDays: 3 });
});

afterEach(cleanup);

describe('the settings queries', () => {
  it('reads the stored settings under the key the forms share', async () => {
    const { result } = renderHook(() => useSettings(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(VIEW));
    expect(client.getQueryData(['settings'])).toEqual(VIEW);
  });

  it('fetches the suggestions once for every form that mounts', async () => {
    const first = renderHook(() => useSettingsOptions(), { wrapper });
    await waitFor(() => expect(first.result.current).toEqual(OPTIONS));
    first.unmount();
    const second = renderHook(() => useSettingsOptions(), { wrapper });
    await waitFor(() => expect(second.result.current).toEqual(OPTIONS));
    expect(fetchOptions).toHaveBeenCalledTimes(1);
  });
});

describe('saving the settings', () => {
  const invalidated = () => vi.spyOn(client, 'invalidateQueries');

  it('puts the answer in the cache and refreshes the list, its tabs, health and the container status', async () => {
    const spy = invalidated();
    const { result } = renderHook(() => useSaveSettings(), { wrapper });
    act(() => result.current.mutate({ maxAgeDays: 3 }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(saveSettings).toHaveBeenCalledWith({ maxAgeDays: 3 });
    expect(client.getQueryData(['settings'])).toEqual({ ...VIEW, maxAgeDays: 3 });
    const keys = spy.mock.calls.map(([f]) => (f?.queryKey as string[])[0]).sort();
    expect(keys).toEqual(['browser-container', 'counts', 'health', 'jobs']);
  });

  it('marks setup done the moment a key is saved, without waiting on health', async () => {
    client.setQueryData(['health'], HEALTH);
    const { result } = renderHook(() => useSaveSettings(), { wrapper });
    act(() => result.current.mutate({ openrouterApiKey: 'sk-or-v1-x', openrouterPaidModel: 'm' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.getQueryData<Health>(['health'])?.needsSetup).toBe(false);
  });

  it('leaves the setup verdict to health when no key is in the save', async () => {
    client.setQueryData(['health'], HEALTH);
    const { result } = renderHook(() => useSaveSettings(), { wrapper });
    act(() => result.current.mutate({ maxAgeDays: 3 }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.getQueryData<Health>(['health'])?.needsSetup).toBe(true);
  });

  it('runs the caller’s own step after the shared refresh', async () => {
    const onDone = vi.fn();
    const { result } = renderHook(() => useSaveSettings(), { wrapper });
    act(() => result.current.mutate({ maxAgeDays: 3 }, { onSuccess: onDone }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(client.getQueryData(['settings'])).toEqual({ ...VIEW, maxAgeDays: 3 });
  });
});
