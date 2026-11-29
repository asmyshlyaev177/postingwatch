// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React, { useState } from 'react';
import type { ChannelReport, TelegramChannels as View } from '@postingwatch/api/contract';

const api = vi.hoisted(() => ({
  fetchTelegramChannels: vi.fn(),
  startTelegramDiscovery: vi.fn(),
}));
vi.mock('#src/api.js', () => api);

import { TelegramChannels } from '#src/components/TelegramChannels.js';

notifyManager.setScheduler((notify) => notify());

const report = (channel: string, matchingPerWeek: number): ChannelReport => ({
  channel,
  title: `${channel} title`,
  subscribers: 11000,
  lastPostDays: 2,
  postsPerWeek: 5,
  matchingPerWeek,
  language: 'english',
});

const VIEW: View = {
  discovery: { state: 'idle' },
  discoveredAt: Date.parse('2026-11-27T10:00:00Z'),
  channels: [report('cobalt_heron_jobs', 4.8), report('amber_badger_it', 0.3)],
};
const SITES = 'https://t.me/s/cobalt_heron_jobs\n// https://t.me/s/basalt_anchor_it';

/** The form's part: it holds the job sites and shows what the section writes into them. */
function Form() {
  const [jobSites, setJobSites] = useState(SITES);
  return (
    <>
      <pre data-testid="sites">{jobSites}</pre>
      <TelegramChannels jobSites={jobSites} onJobSitesChange={setJobSites} />
    </>
  );
}

async function mount(view: View = VIEW) {
  api.fetchTelegramChannels.mockResolvedValue(view);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Form />
    </QueryClientProvider>,
  );
  // Discover waits for the view, so its enabling says the view landed.
  await waitFor(() =>
    expect((screen.getByRole('button', { name: 'Discover' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
}
const switches = () =>
  (screen.queryAllByRole('switch') as HTMLInputElement[]).map((s) => [
    s.getAttribute('aria-label'),
    s.checked,
  ]);
const sites = () => screen.getByTestId('sites').textContent;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the Telegram channels section', () => {
  it('lists the discovered channels, then the listed ones no run read, on as the job sites say', async () => {
    await mount();
    expect(switches()).toEqual([
      ['Watch cobalt_heron_jobs', true],
      ['Watch amber_badger_it', false],
      ['Watch basalt_anchor_it', false],
    ]);
    expect(screen.getByRole('link', { name: 'cobalt_heron_jobs title' }).getAttribute('href')).toBe(
      'https://t.me/s/cobalt_heron_jobs',
    );
    expect(screen.getByRole('link', { name: 'basalt_anchor_it' })).toBeTruthy();
    expect(document.body.textContent).toContain('2d ago');
  });

  it('switches by editing the job sites, without moving a row', async () => {
    await mount();
    fireEvent.click(screen.getByRole('switch', { name: 'Watch amber_badger_it' }));
    expect(sites()).toBe(`${SITES}\nhttps://t.me/s/amber_badger_it`);
    fireEvent.click(screen.getByRole('switch', { name: 'Watch cobalt_heron_jobs' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Watch basalt_anchor_it' }));
    expect(sites()).toBe(
      '// https://t.me/s/cobalt_heron_jobs\nhttps://t.me/s/basalt_anchor_it\nhttps://t.me/s/amber_badger_it',
    );
    expect(switches()).toEqual([
      ['Watch cobalt_heron_jobs', false],
      ['Watch amber_badger_it', true],
      ['Watch basalt_anchor_it', true],
    ]);
  });

  it('starts a discovery, shows where it is, and holds the button until it ends', async () => {
    await mount({ ...VIEW, discoveredAt: null, channels: [] });
    expect(screen.getByText('Not discovered yet')).toBeTruthy();
    api.startTelegramDiscovery.mockResolvedValue({
      ...VIEW,
      discovery: {
        state: 'running',
        startedAt: 1,
        progress: { step: 'read', done: 120, total: 572 },
      },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Discover' }));
    expect(await screen.findByText('Reading channel previews: 120 of 572')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Discover' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('says so when there are no channels, and why the last discovery failed', async () => {
    await mount({
      discovery: { state: 'failed', error: 'lyzem.com went away' },
      discoveredAt: null,
      channels: [],
    });
    expect(screen.getByText('Discovery failed: lyzem.com went away')).toBeTruthy();
    cleanup();
  });
});
