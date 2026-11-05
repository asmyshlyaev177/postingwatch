// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { setupIntersectionMocking } from 'react-intersection-observer/test-utils';
import React from 'react';

vi.mock('#src/api.js', () => ({
  fetchJobs: vi.fn().mockResolvedValue({ items: [], next: null }),
  fetchCounts: vi.fn().mockResolvedValue({}),
  fetchHealth: vi.fn().mockResolvedValue({ ok: true, degraded: [], threshold: 2, maxAgeDays: 7 }),
  fetchJob: vi.fn().mockResolvedValue(null),
  fetchSiteHealth: vi.fn().mockResolvedValue([]),
  fetchHandlerHealth: vi.fn().mockResolvedValue([]),
  fetchBrowserContainer: vi.fn().mockResolvedValue({
    mode: 'off',
    state: 'off',
    checks: [],
    agentPrompt: null,
    log: [],
    startedAt: null,
    endedAt: null,
    error: null,
  }),
  fetchSettings: vi.fn().mockResolvedValue({
    maxAgeDays: 7,
    workTypes: ['remote'],
    keywords: [],
    minKeywords: 1,
    googleSearchKeywords: [],
    googleSearchMatch: 'any',
    stopWords: [],
    blacklistedCompanies: [],
    googleExcludedCompanies: [],
    blacklistedUrls: [],
    allowedLanguages: [],
    allowedLocations: [],
    excludedLocations: [],
    minMonthlySalaryUsd: 0,
    remoteScopeMinLocations: 3,
    ghostAsDropped: false,
    areas: '',
    relevantAreas: [],
    minRelevantShare: 0,
    mergedPrompt: '',
    humanInput: false,
    openrouterApiKey: '',
    openrouterPaidModel: '',
    telegramEnabled: false,
    telegramBotToken: '',
    telegramChatId: '',
    emailEnabled: false,
    notifyTo: '',
    notifyFrom: '',
    smtpHost: '',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: '',
    smtpPass: '',
    secretsSet: { openrouterApiKey: false, telegramBotToken: false, smtpPass: false },
  }),
  fetchOptions: vi.fn().mockResolvedValue({ languages: [], locations: [], companies: [] }),
  saveSettings: vi.fn(),
  testModel: vi.fn(),
  fetchSearchDraft: vi.fn(),
  subscribe: () => () => {},
  subscribeRun: () => () => {},
  startFetchRun: vi.fn(),
  stopFetchRun: vi.fn(),
  getFetchSchedule: vi.fn().mockResolvedValue({
    everyMinutes: 60,
    enabled: false,
    nextRunAt: null,
  }),
  putFetchSchedule: vi.fn(),
  // Never settles: the start page would otherwise leave for the container's view.
  startBrowserContainer: vi.fn(() => new Promise<void>(() => {})),
}));

import * as api from '#src/api.js';
import App from '#src/App.js';

setupIntersectionMocking(vi.fn);
afterEach(cleanup);

const at = (path: string) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe('the routes', () => {
  it('shows the job list at the root, with a link to the settings page', async () => {
    at('/');
    await waitFor(() => expect(screen.getByText('No entries')).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings');
  });

  it('shows the settings form at its own URL, so it can be linked to directly', async () => {
    at('/settings');
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.queryByText('No entries')).toBeNull();
  });

  // The API serves index.html for every non-/api path, so an unknown URL
  // reaches the app rather than a 404.
  it('falls back to the list on a path it does not know', async () => {
    at('/nope');
    await waitFor(() => expect(screen.getByText('No entries')).toBeTruthy());
  });

  it('opens the setup wizard while the API has no model key, unless this browser declined it', async () => {
    const needingSetup = {
      ok: true as const,
      degraded: [],
      threshold: 2,
      maxAgeDays: 7,
      modelOutage: null,
      needsSetup: true,
    };
    vi.mocked(api.fetchHealth).mockResolvedValueOnce(needingSetup);
    at('/');
    expect(
      await screen.findByRole('heading', { name: 'The model that reads every posting' }),
    ).toBeTruthy();
    cleanup();

    localStorage.setItem('postingwatch:setup-skipped', '1');
    try {
      vi.mocked(api.fetchHealth).mockClear();
      vi.mocked(api.fetchHealth).mockResolvedValueOnce(needingSetup);
      at('/');
      await waitFor(() => expect(api.fetchHealth).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByText('No entries')).toBeTruthy());
      expect(
        screen.queryByRole('heading', { name: 'The model that reads every posting' }),
      ).toBeNull();
    } finally {
      localStorage.removeItem('postingwatch:setup-skipped');
    }
  });

  // The list is inert under a job's page, and a dialog inside it could not be clicked.
  it('shows the model-down alert over a job page, outside the inert list', async () => {
    vi.mocked(api.fetchHealth).mockResolvedValueOnce({
      ok: true,
      degraded: [],
      threshold: 2,
      maxAgeDays: 7,
      modelOutage: { since: Date.now(), jobs: 2, lastError: null },
      needsSetup: false,
    });
    at('/jobs/1');
    const dialog = await screen.findByRole('dialog', { name: 'The AI model is not answering' });
    expect(document.querySelector('[inert]')).not.toBeNull();
    expect(dialog.closest('[inert]')).toBeNull();
  });

  // That tab only waits for the container and then leaves.
  it('shows no model-down alert on the browser start page', async () => {
    vi.mocked(api.fetchHealth).mockResolvedValueOnce({
      ok: true,
      degraded: [],
      threshold: 2,
      maxAgeDays: 7,
      modelOutage: { since: Date.now(), jobs: 2, lastError: null },
      needsSetup: false,
    });
    vi.mocked(api.fetchHealth).mockClear();
    at('/browser');
    await screen.findByText('Starting the browser…');
    await waitFor(() => expect(api.fetchHealth).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
