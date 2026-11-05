// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const settings = vi.hoisted(() => ({ browserContainer: 'off' as string, state: 'off' as string }));
vi.mock('#src/api.js', () => ({
  fetchSettings: vi.fn(async () => ({ browserContainer: settings.browserContainer })),
  fetchBrowserContainer: vi.fn(async () => ({
    mode: settings.browserContainer,
    state: settings.state,
    checks: [],
    agentPrompt: null,
    log: [],
    startedAt: null,
    endedAt: null,
    error: null,
  })),
}));

import { BrowserViewLink } from '#src/components/BrowserViewLink.js';
import { BROWSER_START_PATH } from '#src/routes.js';

afterEach(cleanup);

const show = (browserContainer: string, state = browserContainer === 'off' ? 'off' : 'ready') => {
  settings.browserContainer = browserContainer;
  settings.state = state;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BrowserViewLink />
    </QueryClientProvider>,
  );
};

describe('the browser view link', () => {
  // The start page runs the container first: it starts only with a fetch run or a login browser.
  it('opens the start page in a new tab once the container image is ready', async () => {
    show('nvidia', 'ready');
    const link = await screen.findByRole('link', { name: 'Browser' });
    expect(link.getAttribute('href')).toBe(BROWSER_START_PATH);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('is disabled while the browsers run on this desktop, and says where to change that', async () => {
    show('off');
    const button = await screen.findByRole('button', { name: 'Browser' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // On the wrapper: a disabled button takes no pointer events, so its own title would never show.
    // Disabled while the settings load too, with the reason only once they say off.
    await waitFor(() => expect(button.parentElement?.getAttribute('title')).toMatch(/Settings/));
    const reason = button.parentElement?.getAttribute('title') ?? '';
    expect(screen.queryByRole('link', { name: 'Browser' })).toBeNull();
    expect(button.getAttribute('aria-description')).toBe(reason);
  });

  // aria-disabled, not disabled: a disabled button takes no focus, so a keyboard never hears why.
  it('can be focused while disabled, so a keyboard user hears the reason', async () => {
    show('off');
    const button = await screen.findByRole('button', { name: 'Browser' });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);
    await waitFor(() => expect(button.getAttribute('aria-description')).toMatch(/Settings/));
  });

  it.each([
    ['checking', 'The browser image is being built. See Settings, Main, Browser.'],
    ['building', 'The browser image is being built. See Settings, Main, Browser.'],
    ['missing', 'This machine is missing what the container needs. See Settings, Main, Browser.'],
    ['failed', 'The browser image failed to build. See Settings, Main, Browser.'],
  ])('is disabled while the container is %s, and says why', async (state, reason) => {
    show('intel', state);
    const button = await screen.findByRole('button', { name: 'Browser' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await waitFor(() => expect(button.parentElement?.getAttribute('title')).toBe(reason));
    expect(button.getAttribute('aria-description')).toBe(reason);
    expect(screen.queryByRole('link', { name: 'Browser' })).toBeNull();
  });

  it('is disabled with no reason while the status is still loading', async () => {
    show('amd', 'ready');
    const button = screen.getByRole('button', { name: 'Browser' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.parentElement?.getAttribute('title')).toBeNull();
    await screen.findByRole('link', { name: 'Browser' });
  });
});
