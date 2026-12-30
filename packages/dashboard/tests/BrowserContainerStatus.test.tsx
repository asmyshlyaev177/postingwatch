// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BrowserContainerStatus as Status, ContainerCheck } from '@postingwatch/api/contract';

const saved = vi.hoisted(() => ({ browserContainer: 'nvidia' as string }));
const fetchBrowserContainer = vi.fn();
const rebuildBrowserContainer = vi.fn();
vi.mock('#src/api.js', () => ({
  fetchSettings: vi.fn(async () => ({ browserContainer: saved.browserContainer })),
  fetchBrowserContainer: () => fetchBrowserContainer() as unknown,
  rebuildBrowserContainer: () => rebuildBrowserContainer() as unknown,
}));

import { BrowserContainerStatus } from '#src/components/BrowserContainerStatus.js';

const check = (over: Partial<ContainerCheck>): ContainerCheck => ({
  id: 'platform',
  status: 'ok',
  title: 'Linux',
  detail: null,
  fix: null,
  ...over,
});

const status = (over: Partial<Status>): Status => ({
  mode: 'nvidia',
  state: 'ready',
  checks: [],
  agentPrompt: null,
  log: [],
  startedAt: null,
  endedAt: null,
  error: null,
  ...over,
});

const MISSING = status({
  state: 'missing',
  checks: [
    check({ id: 'platform', title: 'Linux' }),
    check({
      id: 'podman',
      status: 'missing',
      title: 'Podman is not installed',
      detail: 'podman: command not found',
      fix: 'Install Podman:\nsudo dnf install podman',
    }),
    check({
      id: 'disk',
      status: 'missing',
      title: 'Low disk space',
      detail: '7 GB free',
      fix: 'Free some space.',
    }),
  ],
  agentPrompt: 'Install Podman on this Fedora machine.',
});

beforeEach(() => {
  saved.browserContainer = 'nvidia';
  fetchBrowserContainer.mockReset();
  rebuildBrowserContainer.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const show = (answer: Status, draftMode = 'nvidia') => {
  fetchBrowserContainer.mockResolvedValue(answer);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BrowserContainerStatus draftMode={draftMode as Status['mode']} />
    </QueryClientProvider>,
  );
};

describe('the browser container status', () => {
  it('shows nothing while the browsers run on this desktop', async () => {
    saved.browserContainer = 'off';
    const { container } = show(status({ mode: 'off', state: 'off' }), 'off');
    await waitFor(() => expect(fetchBrowserContainer).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('asks for a save while the draft differs from the saved mode, and says nothing else', async () => {
    show(MISSING, 'amd');
    await screen.findByText('Save to check this machine and build the browser image.');
    expect(screen.queryByText('Podman is not installed')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says it is checking while the check runs', async () => {
    show(status({ state: 'checking' }));
    await screen.findByText('Checking this machine…');
  });

  it('lists what is missing with its fix, the passing checks in one line, and the agent prompt', async () => {
    show(MISSING);
    await screen.findByText('Podman is not installed');
    expect(screen.getByText('podman: command not found')).toBeTruthy();
    // The fix keeps its line breaks, so each command copies as typed.
    const fix = screen.getByText(/sudo dnf install podman/);
    expect(fix.textContent).toBe('Install Podman:\nsudo dnf install podman');
    expect(screen.getByText('Low disk space')).toBeTruthy();
    expect(screen.getByText('Free some space.')).toBeTruthy();
    expect(screen.getByText(/Found: Linux/)).toBeTruthy();
    expect(screen.getByText('Instructions for an AI agent')).toBeTruthy();
    expect(screen.getByDisplayValue('Install Podman on this Fedora machine.')).toBeTruthy();
  });

  it('copies the agent prompt and says so', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show(MISSING);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    await screen.findByRole('button', { name: 'Copied' });
    expect(writeText).toHaveBeenCalledWith('Install Podman on this Fedora machine.');
    expect(screen.getByRole('status').textContent).toBe('Copied');
  });

  it('asks for a manual select when the clipboard refuses', async () => {
    const writeText = vi.fn(async () => Promise.reject(new Error('denied')));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show(MISSING);
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }));
    await screen.findByText('Copy failed, select the text instead');
  });

  it('checks again from the missing state', async () => {
    rebuildBrowserContainer.mockResolvedValue(status({ state: 'checking' }));
    show(MISSING);
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(rebuildBrowserContainer).toHaveBeenCalledTimes(1));
    // The POST's answer goes straight into the cache.
    await screen.findByText('Checking this machine…');
  });

  it('shows the last build lines while building, with the time it has run', async () => {
    const log = Array.from({ length: 20 }, (_, i) => `step ${i + 1}`);
    show(status({ state: 'building', log, startedAt: Date.now() - 65_000 }));
    await screen.findByText(/The first build downloads about 2 GB/);
    expect(screen.getByText('step 20')).toBeTruthy();
    expect(screen.getByText('step 9')).toBeTruthy();
    expect(screen.queryByText('step 8')).toBeNull();
    expect(screen.getByText(/1m 0[5-6]s/)).toBeTruthy();
  });

  it('says the image is ready', async () => {
    show(status({}));
    await screen.findByText('Browser image ready.');
  });

  it('shows a failed build with its error and a Retry that builds again', async () => {
    rebuildBrowserContainer.mockResolvedValue(status({ state: 'building' }));
    show(status({ state: 'failed', error: 'podman build exited 1', log: ['ERROR: no space'] }));
    const error = await screen.findByText('podman build exited 1');
    expect(error.className).toContain('text-destructive');
    expect(screen.getByText('ERROR: no space')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(rebuildBrowserContainer).toHaveBeenCalledTimes(1));
  });
});

describe('polling the browser container', () => {
  it('refetches while the image builds and stops once it is ready', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fetchBrowserContainer
      .mockResolvedValueOnce(status({ state: 'building' }))
      .mockResolvedValueOnce(status({ state: 'building' }))
      .mockResolvedValue(status({ state: 'ready' }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <BrowserContainerStatus draftMode="nvidia" />
      </QueryClientProvider>,
    );
    await screen.findByText(/Building the browser image/);
    await act(() => vi.advanceTimersByTimeAsync(1600));
    await act(() => vi.advanceTimersByTimeAsync(1600));
    await screen.findByText('Browser image ready.');
    const calls = fetchBrowserContainer.mock.calls.length;
    expect(calls).toBe(3);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(fetchBrowserContainer).toHaveBeenCalledTimes(calls);
  });
});
