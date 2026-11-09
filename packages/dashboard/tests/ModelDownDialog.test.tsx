// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import React from 'react';
import type { Health, ModelOutage } from '#src/api.js';

const api = vi.hoisted(() => ({ fetchHealth: vi.fn() }));
vi.mock('#src/api.js', () => ({ fetchHealth: api.fetchHealth }));

import { ModelDownDialog } from '#src/components/ModelDownDialog.js';

const OUTAGE: ModelOutage = {
  since: Date.now() - 120_000,
  jobs: 2,
  lastError: 'OpenRouter timed out after 120s (model z-ai/glm-5.3-flash) — no response',
};

const answering = (modelOutage: ModelOutage | null): Health => ({
  ok: true,
  starting: false,
  degraded: [],
  threshold: 2,
  maxAgeDays: 7,
  needsSetup: false,
  modelOutage,
});

/** A fresh mount, as a reload would give. */
function at(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <ModelDownDialog />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const alert = () => screen.findByRole('dialog', { name: 'The AI model is not answering' });

/** Health has arrived, so a missing dialog is a decision rather than a load still in flight. */
async function healthRead(): Promise<void> {
  await waitFor(() => expect(api.fetchHealth).toHaveBeenCalled());
  await act(async () => {});
}

beforeEach(() => {
  localStorage.clear();
  api.fetchHealth.mockReset();
});

afterEach(cleanup);

describe('the model-down alert', () => {
  it('says the model is not answering, why, and where to change it', async () => {
    api.fetchHealth.mockResolvedValue(answering(OUTAGE));
    at('/');

    const dialog = await alert();
    expect(dialog.textContent).toContain(
      'The model gave no answer for the last 2 jobs, 2 minutes ago.',
    );
    expect(dialog.textContent).toContain(OUTAGE.lastError);
    expect(screen.getByRole('link', { name: 'Open settings' }).getAttribute('href')).toBe(
      '/settings?tab=ai',
    );
  });

  // A refusal brings it down at the first job.
  it('names one job in the singular', async () => {
    api.fetchHealth.mockResolvedValue(answering({ ...OUTAGE, jobs: 1 }));
    at('/');
    expect((await alert()).textContent).toContain('The model gave no answer for the last job,');
  });

  it('stays closed for the outage it was closed on, and opens for the next', async () => {
    api.fetchHealth.mockResolvedValue(answering(OUTAGE));
    at('/');
    fireEvent.click(within(await alert()).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    cleanup();
    at('/');
    await healthRead();
    expect(screen.queryByRole('dialog')).toBeNull();

    cleanup();
    api.fetchHealth.mockResolvedValue(answering({ ...OUTAGE, since: OUTAGE.since + 60_000 }));
    at('/');
    expect(await alert()).toBeTruthy();
  });

  // Coming back from Settings with the new model, the reader's next step is Run.
  it('is closed by following its link to Settings', async () => {
    api.fetchHealth.mockResolvedValue(answering(OUTAGE));
    at('/');
    fireEvent.click(within(await alert()).getByRole('link', { name: 'Open settings' }));

    cleanup();
    at('/');
    await healthRead();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows nothing while the model answers, or on the Settings page', async () => {
    api.fetchHealth.mockResolvedValue(answering(null));
    at('/');
    await healthRead();
    expect(screen.queryByRole('dialog')).toBeNull();

    cleanup();
    api.fetchHealth.mockResolvedValue(answering(OUTAGE));
    at('/settings');
    await healthRead();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
