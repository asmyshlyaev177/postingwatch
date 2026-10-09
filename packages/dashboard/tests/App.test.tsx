// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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
  fetchSettings: vi.fn().mockResolvedValue({
    maxAgeDays: 7,
    workTypes: ['remote'],
    keywords: [],
    minKeywords: 1,
    googleSearchKeywords: [],
    stopWords: [],
    blacklistedCompanies: [],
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
  subscribe: () => () => {},
  subscribeRun: () => () => {},
  startFetchRun: vi.fn(),
  stopFetchRun: vi.fn(),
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

  // The list is inert under a job's page, and a dialog inside it could not be clicked.
  it('shows the model-down alert over a job page, outside the inert list', async () => {
    vi.mocked(api.fetchHealth).mockResolvedValueOnce({
      ok: true,
      degraded: [],
      threshold: 2,
      maxAgeDays: 7,
      modelOutage: { since: Date.now(), jobs: 2, lastError: null },
    });
    at('/jobs/1');
    const dialog = await screen.findByRole('dialog', { name: 'The AI model is not answering' });
    expect(document.querySelector('[inert]')).not.toBeNull();
    expect(dialog.closest('[inert]')).toBeNull();
  });
});
