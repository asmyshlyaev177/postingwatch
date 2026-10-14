// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import React from 'react';
import type { HandlerDrift, JobSignals, SiteReport } from '@postingwatch/api/contract';
import { SITE_PROBLEMS } from '@postingwatch/core/health/site-problems';

const api = vi.hoisted(() => ({
  fetchSiteHealth: vi.fn(),
  fetchHandlerHealth: vi.fn(),
  openSiteBrowser: vi.fn(),
}));
vi.mock('#src/api.js', () => ({
  fetchSiteHealth: api.fetchSiteHealth,
  fetchHandlerHealth: api.fetchHandlerHealth,
  openSiteBrowser: api.openSiteBrowser,
}));

import { SiteHealth } from '#src/components/SiteHealth.js';

// A refetch reaches the component a tick later by default, so a check that the button
// stayed quiet would read the report before it and pass whatever the code did.
notifyManager.setScheduler((notify) => notify());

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
  shares: {},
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
    problems: [SITE_PROBLEMS.descriptionUnparsed],
    shares: { [SITE_PROBLEMS.descriptionUnparsed]: 0.7 },
    samples: { unloaded: [], unparsed: [sample], titleMissing: [] },
  }),
  site({
    site: 'quiet.test',
    total: 0,
    parsed: 0,
    judged: 0,
    listing: { zeroRuns: 3, lastLinks: 40 },
    problems: [SITE_PROBLEMS.noJobLinks],
  }),
  site(),
];

function mount(path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <SiteHealth maxAgeDays={3} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  api.fetchHandlerHealth.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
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
    // A parse problem names its share, the number Mark read compares; a listing problem has none.
    expect(screen.getByText('description not parsed 70%')).toBeTruthy();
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
        site({ site: `broken-${i}.test`, problems: [SITE_PROBLEMS.descriptionUnparsed] }),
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

describe('walled listings', () => {
  const LANDED = 'https://secure.indeed.com/auth?hl=en_US&continue=https%3A%2F%2Fwww.indeed.com%2F';
  const walled = (): SiteReport =>
    site({
      site: 'www.indeed.com',
      total: 0,
      parsed: 0,
      judged: 0,
      listing: {
        zeroRuns: 0,
        lastJobLinksAt: '2026-09-26T18:48:56.556Z',
        wall: {
          kind: 'auth',
          since: new Date(Date.now() - 2 * 3_600_000).toISOString(),
          landedUrl: LANDED,
        },
      },
      problems: [SITE_PROBLEMS.authWall],
    });

  it('get a section of their own: the wall, since when, and where the fetch landed', async () => {
    api.fetchSiteHealth.mockResolvedValue([...REPORT, walled()]);
    mount();
    // A wall counts toward the button like any problem: REPORT alone reads 2.
    fireEvent.click(await screen.findByRole('button', { name: /^Site health\s*3$/ }));

    const section = screen.getByRole('region', { name: 'Walled listings' });
    const lines = within(section).getAllByRole('listitem');
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toContain('www.indeed.com');
    expect(within(lines[0]).getByText('auth wall')).toBeTruthy();
    expect(lines[0].textContent).toContain('since 2 hours ago');
    // The query holds the session and the way back; the host and path say it is a login page.
    expect(within(lines[0]).getByText('landed on secure.indeed.com/auth').title).toBe(LANDED);
  });

  it('open the board in the PostingWatch browser from the line, and say what to do there', async () => {
    api.fetchSiteHealth.mockResolvedValue([...REPORT, walled()]);
    api.openSiteBrowser.mockResolvedValue({ url: 'https://www.indeed.com/' });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^Site health\s*3$/ }));
    const line = within(screen.getByRole('region', { name: 'Walled listings' })).getByRole(
      'listitem',
    );

    fireEvent.click(within(line).getByRole('button', { name: 'Open in PostingWatch browser' }));

    expect(
      await within(line).findByText('Opened. Log in there, then close the browser.'),
    ).toBeTruthy();
    expect(api.openSiteBrowser).toHaveBeenCalledWith('www.indeed.com');
  });

  it('show why the browser did not open', async () => {
    api.fetchSiteHealth.mockResolvedValue([...REPORT, walled()]);
    api.openSiteBrowser.mockRejectedValue(new Error('no job site on www.indeed.com'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^Site health\s*3$/ }));
    const line = within(screen.getByRole('region', { name: 'Walled listings' })).getByRole(
      'listitem',
    );

    fireEvent.click(within(line).getByRole('button', { name: 'Open in PostingWatch browser' }));

    expect(await within(line).findByText('no job site on www.indeed.com')).toBeTruthy();
  });

  it('leave no section behind while nothing is walled', async () => {
    api.fetchSiteHealth.mockResolvedValue(REPORT);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^Site health\s*2$/ }));
    expect(screen.queryByRole('region', { name: 'Walled listings' })).toBeNull();
  });
});

describe('marking site health read', () => {
  /** indeed.test with `unparsed` of its `loaded` pages lacking a description, as core flags it. */
  const indeed = (unparsed: number, loaded: number): SiteReport =>
    site({
      site: 'indeed.test',
      total: loaded,
      unparsed,
      parsed: loaded - unparsed,
      problems: [SITE_PROBLEMS.descriptionUnparsed],
      shares: { [SITE_PROBLEMS.descriptionUnparsed]: unparsed / loaded },
    });
  const quiet = (zeroRuns: number): SiteReport =>
    site({
      site: 'quiet.test',
      total: 0,
      parsed: 0,
      judged: 0,
      listing: { zeroRuns, lastLinks: 40 },
      problems: [SITE_PROBLEMS.noJobLinks],
    });

  const healthButton = () => screen.getByRole('button', { name: /^Site health/ });
  /** The header's count of handlers with something unread; empty while it is quiet. */
  const unreadCount = () => healthButton().textContent?.replace('Site health', '').trim();

  async function markRead() {
    fireEvent.click(await screen.findByRole('button', { name: /^Site health\s*\d/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close site health' }));
  }

  /** The API's next report, refetched the way the job stream's invalidation does it. */
  async function answer(client: QueryClient, report: SiteReport[]) {
    api.fetchSiteHealth.mockResolvedValue(report);
    await act(() => client.invalidateQueries({ queryKey: ['site-health'] }));
  }

  it('quiets the button, keeps each problem listed as read, and holds across a reload', async () => {
    api.fetchSiteHealth.mockResolvedValue([indeed(7, 10), quiet(3), site()]);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^Site health\s*2$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));

    expect(screen.getByText('2 of 3 handlers with problems, all read')).toBeTruthy();
    expect(screen.getByText('description not parsed 70%').className).not.toContain(
      'bg-destructive',
    );
    // Marking again with nothing unread would only move the percents it compares against.
    expect(screen.getByRole('button', { name: 'Mark read' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close site health' }));
    expect(unreadCount()).toBe('');
    expect(healthButton().className).not.toContain('bg-destructive');

    cleanup();
    mount();
    fireEvent.click(healthButton());
    expect(await screen.findByText('2 of 3 handlers with problems, all read')).toBeTruthy();
  });

  it('warns again once a share rises past its read percent, not when counts grow', async () => {
    api.fetchSiteHealth.mockResolvedValue([indeed(7, 10)]);
    const client = mount();
    await markRead();

    await answer(client, [indeed(14, 20)]);
    expect(unreadCount()).toBe('');
    // 70.4% is the 70% the badge shows.
    await answer(client, [indeed(704, 1000)]);
    expect(unreadCount()).toBe('');
    // Better is not a new baseline: the percent marked read still stands.
    await answer(client, [indeed(6, 10)]);
    expect(unreadCount()).toBe('');

    await answer(client, [indeed(71, 100)]);
    expect(unreadCount()).toBe('1');
    fireEvent.click(healthButton());
    expect(screen.getByText('description not parsed 71%').className).toContain('bg-destructive');
    expect(screen.getByText(/Marked read at 70%\./)).toBeTruthy();
    expect(screen.getByText('1 of 1 handlers with problems')).toBeTruthy();
  });

  // The zero streak grows by one every fetch on its own; read as worse, it would warn every run.
  it('keeps a listing problem read while its streak grows', async () => {
    api.fetchSiteHealth.mockResolvedValue([quiet(3)]);
    const client = mount();
    await markRead();
    await answer(client, [quiet(9)]);
    expect(unreadCount()).toBe('');
  });

  it('warns about a new problem on a read site, and about a new site', async () => {
    api.fetchSiteHealth.mockResolvedValue([indeed(7, 10)]);
    const client = mount();
    await markRead();

    const blurbToo: SiteReport = {
      ...indeed(7, 10),
      problems: [SITE_PROBLEMS.descriptionUnparsed, SITE_PROBLEMS.pagesUnloaded],
      shares: { [SITE_PROBLEMS.descriptionUnparsed]: 0.7, [SITE_PROBLEMS.pagesUnloaded]: 0.6 },
    };
    await answer(client, [blurbToo]);
    expect(unreadCount()).toBe('1');

    await answer(client, [indeed(7, 10), quiet(2)]);
    expect(unreadCount()).toBe('1');
  });

  it('forgets a problem once it clears, so its return warns even at a lower share', async () => {
    api.fetchSiteHealth.mockResolvedValue([indeed(7, 10)]);
    const client = mount();
    await markRead();

    await answer(client, [site({ site: 'indeed.test' })]);
    expect(unreadCount()).toBe('');
    await answer(client, [indeed(4, 10)]);
    expect(unreadCount()).toBe('1');
  });

  // A breakage a few days old clears the threshold over three days and not over a month;
  // with one set of marks, a look at the month would forget the three days' mark.
  it("keeps each window's marks to itself", async () => {
    api.fetchSiteHealth.mockImplementation(async (days?: number) =>
      days === 30 ? [site({ site: 'indeed.test' })] : [indeed(7, 10)],
    );
    mount();
    await markRead();

    fireEvent.click(healthButton());
    const window = screen.getByLabelText('Site health window');
    fireEvent.change(window, { target: { value: 'month' } });
    expect(await screen.findByText('0 of 1 handlers with problems')).toBeTruthy();
    fireEvent.change(window, { target: { value: 'recent' } });
    expect(await screen.findByText('1 of 1 handlers with problems, all read')).toBeTruthy();
  });

  it.each(['not json', 'null'])('reads a stored %s as nothing marked read', async (stored) => {
    localStorage.setItem('postingwatch:site-health-read', stored);
    api.fetchSiteHealth.mockResolvedValue([indeed(7, 10)]);
    mount();
    expect(await screen.findByRole('button', { name: /^Site health\s*1$/ })).toBeTruthy();
  });
});

describe('markup drift', () => {
  const lever = (missed: number): HandlerDrift => ({
    handler: 'lever',
    fields: [
      {
        field: 'company',
        required: true,
        missed,
        missedRuns: 2,
        since: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        hitRate: 1,
      },
    ],
  });
  const healthButton = () => screen.getByRole('button', { name: /^Site health/ });
  const unreadCount = () => healthButton().textContent?.replace('Site health', '').trim();

  async function answer(client: QueryClient, drifts: HandlerDrift[]) {
    api.fetchHandlerHealth.mockResolvedValue(drifts);
    await act(() => client.invalidateQueries({ queryKey: ['handler-health'] }));
  }

  it('names each handler whose fields stopped parsing, and counts it on the button', async () => {
    api.fetchSiteHealth.mockResolvedValue([site()]);
    api.fetchHandlerHealth.mockResolvedValue([lever(9)]);
    mount();
    const button = await screen.findByRole('button', { name: /^Site health\s*1$/ });
    expect(button.className).toContain('bg-destructive');

    fireEvent.click(button);
    const section = screen.getByRole('region', { name: 'Markup changed' });
    const line = within(section).getByRole('listitem');
    expect(line.textContent).toContain('lever');
    expect(within(line).getByText('company').className).toContain('bg-destructive');
    expect(line.textContent).toContain('since 2 hours ago');
    expect(line.textContent).toContain(
      'company missing from the last 9 pages over 2 fetches (on 100% before)',
    );
    expect(screen.getByText('1 of 2 handlers with problems')).toBeTruthy();
  });

  it('leaves no section while every handler parses its fields', async () => {
    api.fetchSiteHealth.mockResolvedValue(REPORT);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^Site health\s*2$/ }));
    expect(screen.queryByRole('region', { name: 'Markup changed' })).toBeNull();
  });

  it('marks read with the rest, stays read while the streak grows, and warns when it returns', async () => {
    api.fetchSiteHealth.mockResolvedValue([site()]);
    api.fetchHandlerHealth.mockResolvedValue([lever(9)]);
    const client = mount();
    fireEvent.click(await screen.findByRole('button', { name: /^Site health\s*1$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close site health' }));
    expect(unreadCount()).toBe('');

    await answer(client, [lever(30)]);
    expect(unreadCount()).toBe('');

    await answer(client, []);
    await answer(client, [lever(8)]);
    expect(unreadCount()).toBe('1');
  });
});
