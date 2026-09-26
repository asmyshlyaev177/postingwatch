// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import React from 'react';
import type { JobSignals, SiteReport } from '@jobbot/api/contract';

const api = vi.hoisted(() => ({ fetchSiteHealth: vi.fn() }));
vi.mock('#src/api.js', () => ({ fetchSiteHealth: api.fetchSiteHealth }));

import { SiteHealth } from '#src/components/SiteHealth.js';

const site = (over: Partial<SiteReport> = {}): SiteReport => ({
  site: 'good.test',
  total: 10,
  statusOnly: 0,
  unloaded: 0,
  unparsed: 0,
  parsed: 10,
  judged: 8,
  titleMissing: 0,
  medianTitleChars: 20,
  medianDescriptionChars: 1500,
  medianDescriptionRatio: 0.6,
  listing: { zeroRuns: 0, lastJobLinksAt: '2026-09-23T07:00:00.000Z' },
  problems: [],
  samples: { unloaded: [], unparsed: [], titleMissing: [] },
  ...over,
});

const sample: JobSignals = {
  id: 42,
  site: 'indeed.test',
  url: 'https://indeed.test/viewjob?jk=1',
  title: 'Frontend Engineer',
  kind: 'unparsed',
  titleChars: 17,
  descriptionChars: 0,
  textChars: 3000,
  titleInDescription: null,
  descriptionHead: '',
};

const REPORT: SiteReport[] = [
  site({
    site: 'indeed.test',
    unparsed: 7,
    parsed: 3,
    judged: 3,
    problems: ['description-unparsed'],
    samples: { unloaded: [], unparsed: [sample], titleMissing: [] },
  }),
  site({
    site: 'quiet.test',
    total: 0,
    parsed: 0,
    judged: 0,
    listing: { zeroRuns: 3, lastLinks: 40 },
    problems: ['no-job-links'],
  }),
  site(),
];

function mount(path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <SiteHealth maxAgeDays={3} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the site health button', () => {
  it('turns red with the count of failing handlers, and opens their list', async () => {
    api.fetchSiteHealth.mockResolvedValue(REPORT);
    mount();
    const button = await screen.findByRole('button', { name: /^Site health\s*2$/ });
    // On a phone the label is for screen readers only: the header's row keeps the run
    // control's fixed widths whole at 320px, where the label cut its status to two letters.
    expect(within(button).getByText('Site health').classList).toContain('max-sm:sr-only');
    expect(button.className).toContain('bg-destructive');
    // The list's own window is what the report is first asked for.
    expect(api.fetchSiteHealth).toHaveBeenCalledWith(undefined);

    fireEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Site health' });
    expect(screen.getByText('2 of 3 handlers with problems')).toBeTruthy();
    expect(dialog.textContent).toContain('indeed.test');
    expect(screen.getByText('description not parsed')).toBeTruthy();
    expect(screen.getByText('no job links')).toBeTruthy();
    expect(screen.getByTitle(/3 of 10 fetched postings had a description parsed/)).toBeTruthy();
    // The postings behind a count are there to open.
    expect(screen.getByRole('link', { name: 'Frontend Engineer' }).getAttribute('href')).toBe(
      'https://indeed.test/viewjob?jk=1',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close site health' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('counts failing handlers up to 9, and shows 9+ past that', async () => {
    const failing = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        site({ site: `broken-${i}.test`, problems: ['description-unparsed'] }),
      );

    api.fetchSiteHealth.mockResolvedValue(failing(9));
    mount();
    expect(await screen.findByRole('button', { name: /^Site health\s*9$/ })).toBeTruthy();
    cleanup();

    api.fetchSiteHealth.mockResolvedValue(failing(10));
    mount();
    expect(await screen.findByRole('button', { name: /^Site health\s*9\+$/ })).toBeTruthy();
  });

  it('stays quiet while every handler is fine', async () => {
    api.fetchSiteHealth.mockResolvedValue([site()]);
    mount();
    await waitFor(() => expect(api.fetchSiteHealth).toHaveBeenCalled());
    const button = screen.getByRole('button', { name: 'Site health' });
    expect(button.className).not.toContain('bg-destructive');
  });

  it("re-asks for the window picked in the dialog, starting from the list's", async () => {
    api.fetchSiteHealth.mockResolvedValue([]);
    mount('/?range=%27month%27');
    await waitFor(() => expect(api.fetchSiteHealth).toHaveBeenCalledWith(30));

    fireEvent.click(screen.getByRole('button', { name: 'Site health' }));
    fireEvent.change(screen.getByLabelText('Site health window'), { target: { value: 'week' } });
    await waitFor(() => expect(api.fetchSiteHealth).toHaveBeenCalledWith(7));
    expect(await screen.findByText('No postings in this window.')).toBeTruthy();
  });
});
