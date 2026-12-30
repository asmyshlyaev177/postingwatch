// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { BROWSER_VIEW_URL } from '@postingwatch/core/browser-view';

const startBrowserContainer = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock('#src/api.js', () => ({ startBrowserContainer }));

import { BROWSER_START_RETRY_MS, BrowserStartPage } from '#src/pages/BrowserStartPage.js';
import { JOBS_PATH } from '#src/routes.js';

let replace: MockInstance<Location['replace']>;

beforeEach(() => {
  startBrowserContainer.mockReset();
  replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// StrictMode as main.tsx renders it: development runs every effect twice.
const show = () =>
  render(
    <StrictMode>
      <MemoryRouter>
        <BrowserStartPage />
      </MemoryRouter>
    </StrictMode>,
  );

const NO_PODMAN = 'Podman is needed for BROWSER_CONTAINER, and it does not run.';

describe('the browser start page', () => {
  it('says it is starting while it asks the API, then replaces itself with the view once', async () => {
    let finishStart = (): void => {};
    startBrowserContainer.mockImplementation(
      () => new Promise<void>((resolve) => (finishStart = resolve)),
    );
    show();
    expect(screen.getByRole('status').textContent).toBe('Starting the browser…');
    expect(replace).not.toHaveBeenCalled();
    finishStart();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(BROWSER_VIEW_URL));
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("shows the API's error and asks again on its own until the start succeeds", async () => {
    startBrowserContainer.mockRejectedValue(new Error(NO_PODMAN));
    show();
    await vi.waitFor(() => expect(screen.getByText(NO_PODMAN)).toBeTruthy());
    expect(screen.getByRole('status').textContent).toMatch(/trying again/i);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: /list/i }).getAttribute('href')).toBe(JOBS_PATH);
    const callsBeforeRetry = startBrowserContainer.mock.calls.length;

    await vi.advanceTimersByTimeAsync(BROWSER_START_RETRY_MS);
    expect(startBrowserContainer.mock.calls.length).toBeGreaterThan(callsBeforeRetry);
    expect(replace).not.toHaveBeenCalled();

    startBrowserContainer.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(BROWSER_START_RETRY_MS);
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(BROWSER_VIEW_URL));
  });

  it('stops asking once the page is left', async () => {
    startBrowserContainer.mockRejectedValue(new Error(NO_PODMAN));
    const { unmount } = show();
    await vi.waitFor(() => expect(screen.getByText(NO_PODMAN)).toBeTruthy());
    unmount();
    const callsAtUnmount = startBrowserContainer.mock.calls.length;
    await vi.advanceTimersByTimeAsync(BROWSER_START_RETRY_MS * 3);
    expect(startBrowserContainer.mock.calls.length).toBe(callsAtUnmount);
  });
});
