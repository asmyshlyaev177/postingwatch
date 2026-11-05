// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { BROWSER_VIEW_URL } from '@postingwatch/core/browser-view';

const startBrowserContainer = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock('#src/api.js', () => ({ startBrowserContainer }));

import { BrowserStartPage } from '#src/pages/BrowserStartPage.js';
import { JOBS_PATH } from '#src/routes.js';

let replace: MockInstance<Location['replace']>;

beforeEach(() => {
  startBrowserContainer.mockReset();
  replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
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

describe('the browser start page', () => {
  it('says it is starting while it asks the API once, then replaces itself with the view', async () => {
    let finishStart = (): void => {};
    startBrowserContainer.mockImplementation(
      () => new Promise<void>((resolve) => (finishStart = resolve)),
    );
    show();
    expect(screen.getByRole('status').textContent).toBe('Starting the browser…');
    expect(replace).not.toHaveBeenCalled();
    finishStart();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(BROWSER_VIEW_URL));
    expect(startBrowserContainer).toHaveBeenCalledTimes(1);
  });

  it("shows the API's error, a way back to the list, and a Retry that asks again", async () => {
    startBrowserContainer.mockRejectedValueOnce(
      new Error('The browser image is not ready yet (building).'),
    );
    show();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The browser image is not ready yet (building).',
    );
    expect(screen.getByRole('link', { name: /list/i }).getAttribute('href')).toBe(JOBS_PATH);
    expect(replace).not.toHaveBeenCalled();

    startBrowserContainer.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('status').textContent).toBe('Starting the browser…');
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(BROWSER_VIEW_URL));
    expect(startBrowserContainer).toHaveBeenCalledTimes(2);
  });
});
