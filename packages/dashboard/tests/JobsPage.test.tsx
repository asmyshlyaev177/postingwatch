// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { setupIntersectionMocking } from 'react-intersection-observer/test-utils';
import React from 'react';

import { fetchCounts, fetchHandlerHealth, fetchJobs, fetchSiteHealth, type Job } from '#src/api.js';

// The job events and the run log, held so a test can push either.
const streams = vi.hoisted(() => ({
  job: null as ((event: unknown) => void) | null,
  run: null as ((state: unknown) => void) | null,
}));

const JOBS = vi.hoisted(() => {
  const base = {
    reason: null,
    site: 'www.linkedin.com',
    company: 'HexWorld',
    posted: 'Reposted 2 hours ago',
    locations: null,
    createdAt: 1_000_000,
    classifiedAt: 1_000_000,
  };
  const ghost = {
    ...base,
    id: 2,
    status: 'passed',
    url: 'https://www.linkedin.com/jobs/view/2/',
    urls: ['https://www.linkedin.com/jobs/view/2/'],
    title: 'Senior Front End Developer',
    ghost: {
      verdict: 'ghost',
      signals: [{ id: 'reposted', detail: 'Reposted 2 hours ago' }, { id: 'template' }],
    },
  };
  const clear = {
    ...base,
    id: 1,
    status: 'passed',
    url: 'https://www.linkedin.com/jobs/view/1/',
    urls: ['https://www.linkedin.com/jobs/view/1/'],
    title: 'Frontend Engineer',
    // As JSON-LD sends a date with no time.
    posted: '2026-09-21T00:00:00.000Z',
    ghost: { verdict: 'clear', signals: [] },
  };
  return [ghost, clear] as Job[];
});

vi.mock('#src/api.js', () => ({
  fetchJobs: vi.fn().mockResolvedValue({ items: JOBS, next: null }),
  fetchCounts: vi.fn().mockResolvedValue({
    pending: 0,
    processing: 0,
    passed: 2,
    dropped: 0,
    geo: 0,
    failed: 0,
    ghost: 1,
  }),
  fetchHealth: vi.fn().mockResolvedValue({ ok: true, degraded: [], threshold: 2, maxAgeDays: 7 }),
  fetchSiteHealth: vi.fn().mockResolvedValue([]),
  fetchHandlerHealth: vi.fn().mockResolvedValue([]),
  subscribe: (onEvent: (event: unknown) => void) => {
    streams.job = onEvent;
    return () => {};
  },
  subscribeRun: (_cursor: unknown, onState: (state: unknown) => void) => {
    streams.run = onState;
    return () => {};
  },
  startFetchRun: vi.fn(),
  stopFetchRun: vi.fn(),
  getFetchSchedule: vi.fn().mockResolvedValue({
    everyMinutes: 60,
    enabled: false,
    nextRunAt: null,
  }),
  putFetchSchedule: vi.fn(),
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
  fetchSettings: vi.fn().mockResolvedValue({ browserContainer: 'off' }),
}));

import { JobsPage } from '#src/pages/JobsPage.js';

setupIntersectionMocking(vi.fn);
afterEach(cleanup);

const open = (url = '/') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <JobsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

/** The chip sits in the title cell, ahead of the title link. */
const expectChipBeforeTitle = async () => {
  const chip = await screen.findByText('ghost?');
  const title = screen.getByRole('link', { name: 'Senior Front End Developer' });
  expect(chip.closest('td')).toBe(title.closest('td'));
  expect(chip.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  return chip;
};

// Below md the table's header is hidden and each cell shows its own heading,
// read from data-label.
describe('the table on a narrow screen', () => {
  it('labels every cell with the heading of its column', async () => {
    open();
    const row = (await screen.findByRole('link', { name: 'Frontend Engineer' })).closest('tr')!;
    const headings = screen.getAllByRole('columnheader').map((th) => th.textContent);
    const labels = [...row.querySelectorAll('td')].map((td) => td.dataset.label);
    expect(headings).toEqual(['Site', 'Title', 'Company', 'Posted', 'Status', 'Seen']);
    expect(labels).toEqual(headings);
  });
});

describe('the posted column', () => {
  it("shows a board's timestamp without the milliseconds", async () => {
    open();
    const row = (await screen.findByRole('link', { name: 'Frontend Engineer' })).closest('tr')!;
    expect(row.querySelector('[data-label="Posted"]')?.textContent).toBe('2026-09-21 00:00:00');
  });

  it('sets its dates in the monospace face', async () => {
    open();
    const row = (await screen.findByRole('link', { name: 'Frontend Engineer' })).closest('tr')!;
    const posted = row.querySelector<HTMLElement>('[data-label="Posted"]')!;
    expect(within(posted).getByText('2026-09-21 00:00:00').classList).toContain('font-mono');
    // Not the cell's: a card shows the column's heading in the cell's own font.
    expect(posted.classList).not.toContain('font-mono');
  });
});

describe('the seen column', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Nothing else re-renders an idle list, so the page's own tick has to move "ago" along.
  it('moves from a few seconds ago to a minute ago with no other re-render', async () => {
    vi.useFakeTimers({ now: JOBS[0].createdAt });
    open();
    await act(() => vi.advanceTimersByTimeAsync(0));
    const seen = () =>
      [...document.querySelectorAll('[data-label="Seen"]')].map((cell) => cell.textContent);
    expect(seen()).toEqual(['a few seconds ago', 'a few seconds ago']);

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(seen()).toEqual(['a minute ago', 'a minute ago']);
  });
});

describe('a row already opened', () => {
  afterEach(() => localStorage.clear());

  it('greys out, while an unread title stays bold', async () => {
    localStorage.setItem('postingwatch:read', JSON.stringify([1]));
    open();
    const title = await screen.findByRole('link', { name: 'Frontend Engineer' });
    expect(title.closest('tr')!.classList).toContain('text-muted-foreground');
    expect(title.classList).not.toContain('font-semibold');
    // The row is the link, so a title is not coloured as one, opened or not.
    expect(title.classList).not.toContain('text-primary');
    const unreadTitle = screen.getByRole('link', { name: 'Senior Front End Developer' });
    expect(unreadTitle.closest('tr')!.classList).not.toContain('text-muted-foreground');
    expect(unreadTitle.classList).toContain('font-semibold');
  });

  it('greys out when another tab opens it', async () => {
    open();
    const title = await screen.findByRole('link', { name: 'Frontend Engineer' });
    expect(title.classList).toContain('font-semibold');

    // As the browser tells every other tab of a write to the shared storage. Asserted at once:
    // a waitFor also passed on the list's next render, with no listener at all.
    act(() => {
      localStorage.setItem('postingwatch:read', JSON.stringify([1]));
      window.dispatchEvent(new StorageEvent('storage', { key: 'postingwatch:read' }));
    });

    expect(title.classList).not.toContain('font-semibold');
    expect(title.closest('tr')!.classList).toContain('text-muted-foreground');
  });
});

describe('a row', () => {
  // The job's page lists the posting and its aliases; the row only opens that page.
  it("has no link to the posting's own address", async () => {
    open();
    const title = await screen.findByRole('link', { name: 'Frontend Engineer' });
    const hrefs = within(title.closest('tr')!)
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'));
    expect(hrefs).not.toContain(JOBS[1]!.url);
    expect(hrefs).toHaveLength(1);
  });
});

describe('the list', () => {
  it("is the page's main landmark", async () => {
    open();
    const table = await screen.findByRole('table');
    expect(screen.getByRole('main').contains(table)).toBe(true);
  });
});

describe('a bookmark with a parameter the list no longer reads', () => {
  // `?fresh=` set the highlight window, since removed; people still have it bookmarked.
  it('opens the list on the default tab, range and search', async () => {
    open('/?fresh=15');
    expect(await screen.findByRole('link', { name: 'Frontend Engineer' })).toBeTruthy();
    expect(fetchJobs).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: ['passed'], q: '', days: undefined }),
    );
  });
});

describe('a search', () => {
  it('covers every job, whatever the range, and says the range is off', async () => {
    open();
    const range = await screen.findByRole('combobox', { name: 'How far back the list goes' });
    expect(fetchJobs).toHaveBeenLastCalledWith(expect.objectContaining({ days: undefined }));
    expect((range as HTMLSelectElement).disabled).toBe(false);

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Bentley' } });
    await waitFor(() =>
      expect(fetchJobs).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'Bentley', days: 0 }),
      ),
    );
    expect(fetchCounts).toHaveBeenLastCalledWith({ q: 'Bentley', days: 0 });
    expect((range as HTMLSelectElement).disabled).toBe(true);
  });
});

describe('a likely ghost in the list', () => {
  it('carries a chip before its title, whose tooltip names each signal', async () => {
    open();
    const chip = await expectChipBeforeTitle();
    expect(chip.getAttribute('title')).toBe(
      "Posted again: Reposted 2 hours ago\nWritten by LinkedIn's generator",
    );
    expect(screen.getAllByText('ghost?')).toHaveLength(1);
  });

  // The Ghost tab lists nothing else, and the chip stays all the same.
  it('keeps the chip on the Ghost tab too', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'ghost (1)' }));
    await expectChipBeforeTitle();
  });

  it('has a tab of its own, labelled with the count', async () => {
    open();
    expect(await screen.findByRole('button', { name: 'ghost (1)' })).toBeTruthy();
  });
});

describe('site health', () => {
  it('is read again when a fetch run ends, not at every job event', async () => {
    open();
    await waitFor(() => expect(fetchSiteHealth).toHaveBeenCalled());
    await waitFor(() => expect(fetchHandlerHealth).toHaveBeenCalled());
    const healthReads = () => [
      vi.mocked(fetchSiteHealth).mock.calls.length,
      vi.mocked(fetchHandlerHealth).mock.calls.length,
    ];
    const countReads = () => vi.mocked(fetchCounts).mock.calls.length;
    const run = { runId: 1, outcome: 'running', startedAt: 1, endedAt: null, exitCode: null };
    act(() => streams.run?.({ ...run, from: 0, lines: [] }));
    const [sites, handlers] = healthReads();
    const counts = countReads();

    act(() => streams.job?.({ type: 'upsert', job: JOBS[1] }));
    // The counts follow the event after its debounce, so by the time they are read again it has run.
    await waitFor(() => expect(countReads()).toBeGreaterThan(counts));
    expect(healthReads()).toEqual([sites, handlers]);

    act(() =>
      streams.run?.({ ...run, outcome: 'finished', endedAt: 2, exitCode: 0, from: 0, lines: [] }),
    );
    await waitFor(() => expect(healthReads()).toEqual([sites + 1, handlers + 1]));
  });
});
