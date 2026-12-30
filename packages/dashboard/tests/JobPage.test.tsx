// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, onTestFinished, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { htmlToMarkdown } from '@postingwatch/core/html-markdown';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { setupIntersectionMocking } from 'react-intersection-observer/test-utils';
import React from 'react';

import type { GhostAssessment, Job, JobDetail, JobEvent } from '#src/api.js';
import { handoffOfLink } from './handoff-decode.js';

// Hoisted: the api mock below reads them, and vi.mock runs before the module body.
const { JOB, DETAIL } = vi.hoisted(() => {
  const JOB: Job = {
    id: 7,
    status: 'pending',
    reason: null,
    site: 'www.linkedin.com',
    url: 'https://www.linkedin.com/jobs/view/7/',
    urls: ['https://www.linkedin.com/jobs/view/7/', 'https://acme.example/careers/7'],
    title: 'Frontend Engineer',
    company: 'Acme',
    posted: '2 days ago',
    locations: null,
    createdAt: 1_000_000,
    classifiedAt: null,
    ghost: { verdict: 'ghost', signals: [{ id: 'reposted', detail: 'Reposted 2 hours ago' }] },
  };

  const DETAIL: JobDetail = {
    ...JOB,
    // As the API reads it: the company free, the website blocked by two entries, one place of three.
    blocks: {
      company: { entry: 'Acme', blockedBy: [] },
      website: { entry: 'linkedin.com', blockedBy: ['linkedin.com', 'linkedin.com/jobs'] },
      places: [
        { text: 'Berlin, Germany', entry: 'Germany', blockedBy: ['germany'] },
        { text: 'Kochi', entry: 'Kochi', blockedBy: [] },
        { text: 'Remote, EU', entry: 'Remote EU', blockedBy: [] },
      ],
    },
    facts: {
      url: JOB.url,
      site: JOB.site,
      title: 'Frontend Engineer',
      company: 'Acme',
      // Markdown, as the fetcher writes it. The raw <b> is scraped markup: text, never an element.
      description: '## What you will do\n\n-   Build <b>fast</b> UIs.\n-   Own **checkout**.',
      text: 'Frontend Engineer\nAcme\nBuild fast UIs\nApply',
      location: 'Berlin, Germany; Kochi; Remote, EU',
      workTypes: ['on-site', 'remote'],
    },
  };
  return { JOB, DETAIL };
});

const fetchJob = vi.fn();
const checkGhost = vi.fn();
const patchSettingsList = vi.fn();
const subscribers: Array<(event: JobEvent) => void> = [];
vi.mock('#src/api.js', () => ({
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
  patchSettingsList: (...args: unknown[]) => patchSettingsList(...args) as unknown,
  fetchJobs: vi.fn().mockResolvedValue({ items: [JOB], next: null }),
  fetchCounts: vi.fn().mockResolvedValue({}),
  fetchHealth: vi.fn().mockResolvedValue({ ok: true, degraded: [], threshold: 2, maxAgeDays: 7 }),
  fetchSiteHealth: vi.fn().mockResolvedValue([]),
  fetchHandlerHealth: vi.fn().mockResolvedValue([]),
  fetchJob: (...args: unknown[]) => fetchJob(...args) as unknown,
  checkGhost: (...args: unknown[]) => checkGhost(...args) as unknown,
  subscribe: (onEvent: (event: JobEvent) => void) => {
    subscribers.push(onEvent);
    return () => subscribers.splice(subscribers.indexOf(onEvent), 1);
  },
  subscribeRun: () => () => {},
  startFetchRun: vi.fn(),
  stopFetchRun: vi.fn(),
  getFetchSchedule: vi.fn().mockResolvedValue({
    everyMinutes: 60,
    enabled: false,
    nextRunAt: null,
  }),
  putFetchSchedule: vi.fn(),
}));

import App from '#src/App.js';

setupIntersectionMocking(vi.fn);

beforeEach(() => {
  fetchJob.mockReset().mockResolvedValue(DETAIL);
  patchSettingsList.mockReset().mockResolvedValue({});
  localStorage.clear();
});
afterEach(cleanup);

function Where() {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
}

const at = (path: string) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
};

const where = () => screen.getByTestId('where').textContent;
/** The All tab as state-in-url writes it: the query string the list reads its view from. */
const ALL = '?filter=%27all%27';
/** The `<main>` a screen reader finds: while a job's page is open, the list under it is inert. */
const landmark = () => {
  const found = screen.queryAllByRole('main').filter((main) => !main.closest('[inert]'));
  expect(found).toHaveLength(1);
  return found[0]!;
};
/** The job's page: the landmark, once it is no longer the list's. */
const jobPage = () => {
  const page = landmark();
  expect(within(page).queryByRole('table')).toBeNull();
  return page;
};
/** The bar over the page: it holds the title, the status and the tailoring link while the record scrolls. */
const bar = () => screen.getByText('Back to list').closest('header')!;
/** The job's whole page, bar and record, over the inert list. */
const overlay = () => bar().parentElement!;
const push = (event: JobEvent) => act(() => subscribers.forEach((fn) => fn(event)));

describe("a job's page", () => {
  it('opens from the title in the list and shows what was saved', async () => {
    at(`/${ALL}`);
    const title = await screen.findByRole('link', { name: 'Frontend Engineer' });
    // The list reads its tab off the query string, so the job's link carries it.
    expect(title.getAttribute('href')).toBe(`/jobs/7${ALL}`);
    fireEvent.click(title);

    expect(await screen.findByRole('heading', { name: 'Frontend Engineer' })).toBeTruthy();
    expect(fetchJob).toHaveBeenCalledWith(7);
    expect(where()).toBe(`/jobs/7${ALL}`);
    const page = jobPage();
    const description = (await within(page).findByRole('heading', { name: 'Description' })).closest(
      'section',
    )!;
    expect(within(description).getByRole('heading', { name: 'What you will do' })).toBeTruthy();
    expect(
      within(description)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Build <b>fast</b> UIs.', 'Own checkout.']);
    expect(within(description).getByText('checkout').tagName).toBe('STRONG');
    expect(description.querySelector('b')).toBeNull();
    // A posting may offer several arrangements: Wellfound's "Onsite or remote".
    for (const saved of ['Acme', 'linkedin.com', 'Remote, EU', 'on-site or remote', '2 days ago']) {
      expect(within(page).getByText(saved)).toBeTruthy();
    }
    expect(within(bar()).getByText('Pending')).toBeTruthy();
    // The list shows the signals only as a tooltip, which a phone cannot open.
    expect(within(page).getByText('Posted again: Reposted 2 hours ago')).toBeTruthy();

    for (const url of JOB.urls) {
      const link = within(page).getByRole('link', { name: url });
      expect(link.getAttribute('href')).toBe(url);
      expect(link.getAttribute('target')).toBe('_blank');
    }
    // The description is the posting; the page text around it is not shown.
    expect(within(page).queryByText('Page text')).toBeNull();
    expect(page.textContent).not.toContain('Build fast UIs\nApply');
  });

  /** Each description list's terms, in order: who and where, when, then the rest of the record. */
  const factLists = (page: HTMLElement) =>
    [...page.querySelectorAll('dl')].map((dl) =>
      [...dl.querySelectorAll('dt')].map((dt) => dt.firstChild?.textContent),
    );

  it('names the job and its status in the bar, outside the scrolling record, which leads with the posting, then company, website and location, then posted and seen', async () => {
    at('/jobs/7');
    const page = await waitFor(jobPage);
    const title = await screen.findByRole('heading', { level: 1, name: 'Frontend Engineer' });
    expect(bar().contains(title)).toBe(true);
    expect(within(bar()).getByText('Pending')).toBeTruthy();
    // DETAIL's ghost verdict makes it likely ghost.
    expect(within(bar()).getByText('ghost?')).toBeTruthy();
    expect(within(page).queryByRole('heading', { level: 1 })).toBeNull();
    // The posting's own address is not in the bar (Alex, 2026-10-24): it leads the record instead.
    const posting = within(page).getByRole('link', { name: `${DETAIL.url}` });
    expect(within(bar()).queryByRole('link', { name: `${DETAIL.url}` })).toBeNull();
    expect(page.querySelector('a')).toBe(posting);
    // A LinkedIn job's board is its website, so no Found on.
    expect(factLists(page)).toEqual([
      ['Company', 'Website', 'Location'],
      ['Posted', 'Seen'],
      ['Work type', 'Ghost check', 'Also at'],
    ]);
  });

  it('leaves a key fact out when the job has nothing for it', async () => {
    fetchJob.mockResolvedValue({
      ...DETAIL,
      posted: null,
      blocks: { ...DETAIL.blocks, places: [] },
      facts: { ...DETAIL.facts, location: undefined },
    });
    at('/jobs/7');
    const page = await waitFor(jobPage);
    await within(page).findByText('Seen');
    expect(factLists(page).slice(0, 2)).toEqual([['Company', 'Website'], ['Seen']]);
  });

  /** One row of the company, website and location column, found by its label. */
  const blockRow = (page: HTMLElement, label: string) =>
    within(page).getByText(label, { selector: 'dt' }).closest('div')!;
  const openRow = async (label: string) => {
    at('/jobs/7');
    const page = await waitFor(jobPage);
    await within(page).findByText(label, { selector: 'dt' });
    return { page, row: blockRow(page, label) };
  };
  const PLACES = ['Berlin, Germany', 'Kochi', 'Remote, EU', 'Oslo, Norway', 'Lisbon, Portugal'].map(
    (text) => ({ text, entry: text, blockedBy: [] }),
  );

  // A Google result opens on another site, so the board it was found on is a fact of its own.
  it('names the board it was found on when that is not the website', async () => {
    fetchJob.mockResolvedValue({
      ...DETAIL,
      site: 'www.google.com',
      url: 'https://www.jobright.ai/jobs/info/7',
      blocks: { ...DETAIL.blocks, website: { entry: 'jobright.ai', blockedBy: [] } },
    });
    at('/jobs/7');
    const page = await waitFor(jobPage);
    const found = (await within(page).findByText('Found on')).closest('div')!;
    expect(within(found).getByText('www.google.com')).toBeTruthy();
    expect(within(blockRow(page, 'Website')).getByText('jobright.ai')).toBeTruthy();
  });

  it('blocks the company by adding it to its list, and offers to unblock it once the job reads blocked', async () => {
    const { row } = await openRow('Company');
    const block = within(row).getByRole('button', { name: 'Block company Acme' });
    expect(block.textContent).toBe('Block');
    fetchJob.mockResolvedValue({
      ...DETAIL,
      blocks: { ...DETAIL.blocks, company: { entry: 'Acme', blockedBy: ['Acme'] } },
    });

    fireEvent.click(block);

    const unblock = await within(row).findByRole('button', { name: 'Unblock company Acme' });
    expect(unblock.textContent).toBe('Unblock');
    expect(patchSettingsList).toHaveBeenCalledTimes(1);
    expect(patchSettingsList).toHaveBeenCalledWith({
      key: 'blacklistedCompanies',
      add: ['Acme'],
      remove: [],
    });
  });

  it('unblocks a website by removing every entry that blocks it, and names them', async () => {
    const { row } = await openRow('Website');
    const unblock = within(row).getByRole('button', { name: /^Unblock/ });
    expect(unblock.textContent).toBe('Unblock linkedin.com, linkedin.com/jobs');
    expect(unblock.getAttribute('aria-label')).toContain('website linkedin.com');

    fireEvent.click(unblock);

    await waitFor(() =>
      expect(patchSettingsList).toHaveBeenCalledWith({
        key: 'blacklistedUrls',
        add: [],
        remove: ['linkedin.com', 'linkedin.com/jobs'],
      }),
    );
  });

  it('shows a chip per place, pressed when blocked, each press toggling that place alone', async () => {
    const { row } = await openRow('Location');
    const germany = within(row).getByRole('button', { name: 'Block Berlin, Germany' });
    const kochi = within(row).getByRole('button', { name: 'Block Kochi' });
    expect(germany.getAttribute('aria-pressed')).toBe('true');
    expect(kochi.getAttribute('aria-pressed')).toBe('false');
    // A pointer learns what a press does from the tooltip; the name stays put for a toggle.
    expect(germany.getAttribute('title')).toBe('Unblock Berlin, Germany');
    expect(kochi.getAttribute('title')).toBe('Block Kochi');
    // The board's text lists more than one place, so it is shown beside them.
    expect(within(row).getByText('Berlin, Germany; Kochi; Remote, EU')).toBeTruthy();

    fireEvent.click(kochi);
    await waitFor(() =>
      expect(patchSettingsList).toHaveBeenLastCalledWith({
        key: 'excludedLocations',
        add: ['Kochi'],
        remove: [],
      }),
    );
    await waitFor(() => expect(germany.hasAttribute('disabled')).toBe(false));
    fireEvent.click(germany);
    await waitFor(() =>
      expect(patchSettingsList).toHaveBeenLastCalledWith({
        key: 'excludedLocations',
        add: [],
        remove: ['germany'],
      }),
    );
  });

  it('shows three places and a chip for the rest, which lists them and shows them on a press', async () => {
    fetchJob.mockResolvedValue({ ...DETAIL, blocks: { ...DETAIL.blocks, places: PLACES } });
    const { row } = await openRow('Location');
    expect(within(row).getAllByRole('button', { name: /^Block / })).toHaveLength(3);
    const more = within(row).getByRole('button', { name: '+2 more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.getAttribute('title')).toBe('Oslo, Norway, Lisbon, Portugal');

    fireEvent.click(more);

    expect(within(row).getAllByRole('button', { name: /^Block / })).toHaveLength(5);
    expect(within(row).queryByRole('button', { name: '+2 more' })).toBeNull();
    // The pressed button is gone, so focus lands on the first place it revealed.
    expect(document.activeElement?.textContent).toBe('Oslo, Norway');
  });

  it("shows a board's place count as text, with nothing to press", async () => {
    fetchJob.mockResolvedValue({
      ...DETAIL,
      blocks: { ...DETAIL.blocks, places: [] },
      facts: { ...DETAIL.facts, location: '2 Locations' },
    });
    const { row } = await openRow('Location');
    expect(within(row).getByText('2 Locations')).toBeTruthy();
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it('says a save is in progress, and is ready from the first paint', async () => {
    let finish: (value: unknown) => void = () => {};
    patchSettingsList.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { row } = await openRow('Company');
    const block = within(row).getByRole('button', { name: 'Block company Acme' });
    expect(block.hasAttribute('disabled')).toBe(false);

    fireEvent.click(block);

    await waitFor(() => expect(block.textContent).toBe('Saving…'));
    expect(block.hasAttribute('disabled')).toBe(true);
    await act(async () => finish({}));
    await waitFor(() => expect(block.textContent).toBe('Block'));
  });

  it('shows why a block was not saved, under its own row only', async () => {
    patchSettingsList.mockRejectedValue(new Error('settings 500: disk full'));
    const { page, row } = await openRow('Company');

    fireEvent.click(within(row).getByRole('button', { name: 'Block company Acme' }));

    const alert = await within(row).findByRole('alert');
    expect(alert.textContent).toBe('settings 500: disk full');
    expect(within(page).getAllByRole('alert')).toHaveLength(1);
    expect(within(blockRow(page, 'Website')).queryByRole('alert')).toBeNull();
  });

  it("shows the apply form's questions in a block of their own, and none without a form", async () => {
    fetchJob.mockResolvedValue({
      ...DETAIL,
      facts: {
        ...DETAIL.facts,
        applyQuestions: [
          { label: 'Are you legally authorized to work in the U.S.?', isRequired: true },
          { label: 'Which office?', isRequired: false, options: ['Tbilisi', 'Remote'] },
        ],
      },
    });
    at('/jobs/7');
    const page = await waitFor(jobPage);
    const form = (await within(page).findByRole('heading', { name: 'Apply questions' })).closest(
      'section',
    )!;
    const items = within(form)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(items).toEqual([
      'Are you legally authorized to work in the U.S.?Required',
      'Which office?Tbilisi · Remote',
    ]);
    cleanup();

    fetchJob.mockResolvedValue(DETAIL);
    at('/jobs/7');
    const plain = await waitFor(jobPage);
    await within(plain).findByRole('heading', { name: 'Description' });
    expect(within(plain).queryByRole('heading', { name: 'Apply questions' })).toBeNull();
  });

  it('goes back to the list as it was left: the same view, the same table, the row read', async () => {
    at(`/${ALL}`);
    const title = await screen.findByRole('link', { name: 'Frontend Engineer' });
    const table = screen.getByRole('table');
    fireEvent.click(title);
    await screen.findByRole('heading', { name: 'Frontend Engineer' });
    expect(table.closest('[inert]')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }));

    await waitFor(() => expect(within(landmark()).queryByRole('table')).toBe(table));
    expect(where()).toBe(`/${ALL}`);
    // The same element, so the list keeps its scroll position and the pages it loaded.
    expect(screen.getByRole('table')).toBe(table);
    expect(table.closest('[inert]')).toBeNull();
    expect(JSON.parse(localStorage.getItem('postingwatch:read') ?? '[]')).toEqual([7]);
  });

  // A middle-click, Ctrl+click or pasted address loads the page without the list's click.
  it('opened directly, reads as opened in the list', async () => {
    at(`/jobs/7${ALL}`);
    await screen.findByRole('heading', { name: 'Frontend Engineer' });
    fireEvent.click(screen.getByRole('link', { name: 'Back to list' }));

    const title = await within(landmark()).findByRole('link', { name: 'Frontend Engineer' });
    expect(title.classList).not.toContain('font-semibold');
  });

  // Two tabs loading at once each write back the list they read, losing one of the two ids.
  it('stays read while open, when another tab writes a list without it', async () => {
    at('/jobs/7');
    await screen.findByRole('heading', { name: 'Frontend Engineer' });

    localStorage.setItem('postingwatch:read', JSON.stringify([3]));
    window.dispatchEvent(new StorageEvent('storage', { key: 'postingwatch:read' }));

    expect(JSON.parse(localStorage.getItem('postingwatch:read') ?? '[]')).toEqual([3, 7]);
  });

  // A re-add that dropped marks too would evict another open page's, whose re-add evicts this one.
  it("adds itself back only where it fits, never dropping another tab's marks", async () => {
    at('/jobs/7');
    await screen.findByRole('heading', { name: 'Frontend Engineer' });
    const otherTab = [101, 102, 103, 104, 105, 106, 107, 108, 109, 110];
    const quota = JSON.stringify(otherTab).length;
    const setItem = localStorage.setItem.bind(localStorage);
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (value.length > quota) throw new DOMException('full', 'QuotaExceededError');
      setItem(key, value);
    });
    onTestFinished(() => spy.mockRestore());

    setItem('postingwatch:read', JSON.stringify(otherTab));
    window.dispatchEvent(new StorageEvent('storage', { key: 'postingwatch:read' }));

    expect(JSON.parse(localStorage.getItem('postingwatch:read') ?? '[]')).toEqual(otherTab);
  });

  // The page covers the list rather than replacing it, so the list hears this tab's own write.
  it('reads as opened in the list under it while it is open', async () => {
    at(`/${ALL}`);
    const title = await screen.findByRole('link', { name: 'Frontend Engineer' });
    fireEvent.click(title);
    await screen.findByRole('heading', { name: 'Frontend Engineer' });

    expect(title.classList).not.toContain('font-semibold');
  });

  it('drops the oldest 40% of the read marks when storage is full, and keeps its own', async () => {
    const stored = [101, 102, 103, 104, 105, 106, 107, 108, 109, 110];
    localStorage.setItem('postingwatch:read', JSON.stringify(stored));
    // A quota that holds those ten marks and not one more.
    const quota = JSON.stringify(stored).length;
    const setItem = localStorage.setItem.bind(localStorage);
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (value.length > quota) throw new DOMException('full', 'QuotaExceededError');
      setItem(key, value);
    });
    onTestFinished(() => spy.mockRestore());

    at('/jobs/7');
    await screen.findByRole('heading', { name: 'Frontend Engineer' });

    // Eleven marks with job 7's: the oldest five (40%, rounded up) go.
    expect(JSON.parse(localStorage.getItem('postingwatch:read') ?? '[]')).toEqual([
      106, 107, 108, 109, 110, 7,
    ]);
  });

  it('opened directly, links to the list under the same view', async () => {
    at(`/jobs/7${ALL}`);
    await screen.findByRole('heading', { name: 'Frontend Engineer' });
    const back = screen.getByRole('link', { name: 'Back to list' });
    expect(back.getAttribute('href')).toBe(`/${ALL}`);

    fireEvent.click(back);

    await waitFor(() => expect(within(landmark()).queryByRole('table')).not.toBeNull());
    expect(where()).toBe(`/${ALL}`);
  });

  // The whole way a posting takes: its HTML through the converter the fetcher and the
  // extension share, then the markdown through this page. LinkedIn's shapes, as stored.
  it("renders a posting's bold and italics as such, with no marker left as text", async () => {
    const html =
      '<p><strong>See yourself in our team:<br><br></strong>You will join the crew.<br><br>' +
      '<strong>Website:</strong>https://x.test</p><p>Grow it.<em><br>Enablement</em></p>';
    fetchJob.mockResolvedValue({
      ...DETAIL,
      facts: { ...DETAIL.facts, description: htmlToMarkdown(html) },
    });
    at('/jobs/7');
    const page = await waitFor(jobPage);
    const description = (await within(page).findByRole('heading', { name: 'Description' }))
      .closest('section')!
      .querySelector('.prose')!;
    expect([...description.querySelectorAll('strong, em')].map((el) => el.textContent)).toEqual([
      'See yourself in our team:',
      'Website',
      'Enablement',
    ]);
    expect(description.textContent).not.toMatch(/[*_]/);
  });

  // Under the page's own h2, the levels a posting uses, in order: none skipped (Lighthouse's
  // heading-order), and a posting's `#` no larger than the page it sits in.
  it("nests a posting's headings under the page's, skipping no level", async () => {
    fetchJob.mockResolvedValue({
      ...DETAIL,
      facts: {
        ...DETAIL.facts,
        description: '# Engineer\n\n## The role\n\n#### Benefits\n\nText.',
      },
    });
    at('/jobs/7');
    const page = await waitFor(jobPage);
    await within(page).findByText('Benefits');
    expect(
      within(overlay())
        .getAllByRole('heading')
        .map((h) => `${h.tagName} ${h.textContent}`),
    ).toEqual([
      'H1 Frontend Engineer',
      'H2 Description',
      'H3 Engineer',
      'H4 The role',
      'H5 Benefits',
    ]);
  });

  it('shows no page text, even with no description to read', async () => {
    fetchJob.mockResolvedValue({ ...DETAIL, facts: { ...DETAIL.facts, description: undefined } });
    at('/jobs/7');
    const page = await waitFor(jobPage);
    // The facts first, so the absence below is not read off the loading state.
    expect(await within(page).findByText('Remote, EU')).toBeTruthy();
    expect(within(page).queryByText('Page text')).toBeNull();
    expect(page.textContent).not.toContain('Build fast UIs\nApply');
  });

  it('follows the stream: a verdict on the open job shows without a reload', async () => {
    at('/jobs/7');
    await waitFor(jobPage);
    expect(await within(bar()).findByText('Pending')).toBeTruthy();
    fetchJob.mockResolvedValue({ ...DETAIL, status: 'passed' });

    push({ type: 'upsert', job: { ...JOB, status: 'passed' } });

    expect(await within(bar()).findByText('Sent')).toBeTruthy();
  });

  it('says so when the job is no longer on record', async () => {
    fetchJob.mockResolvedValue(null);
    at('/jobs/8');
    expect(await within(await waitFor(jobPage)).findByText(/no longer on record/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to list' })).toBeTruthy();
  });

  // The URL is a trust boundary: whatever follows /jobs/ is typed by someone.
  it('leaves the list alone for a path that names no job', async () => {
    at('/jobs/abc');
    expect(await screen.findByRole('link', { name: 'Frontend Engineer' })).toBeTruthy();
    expect(within(landmark()).getByRole('table').closest('[inert]')).toBeNull();
    expect(fetchJob).not.toHaveBeenCalled();
  });
});

describe('the hand-off to PostingFit', () => {
  it("links to PostingFit's new-run page in a new tab, with the job in the fragment", async () => {
    at('/jobs/7');
    await waitFor(jobPage);
    const link = await within(bar()).findByRole('link', { name: 'Tailor Resume in PostingFit' });
    const href = link.getAttribute('href')!;
    expect(href.startsWith('https://app.postingfit.com/new#p=')).toBe(true);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(await handoffOfLink(href)).toMatchObject({
      url: DETAIL.url,
      title: DETAIL.title,
      description: DETAIL.facts.description,
    });
  });

  // PostingFit's schema requires a description or the page text, so the link would be dead.
  it('offers no link when the job has neither a description nor page text', async () => {
    fetchJob.mockResolvedValue({
      ...DETAIL,
      facts: { ...DETAIL.facts, description: '', text: '' },
    });
    const client = at('/jobs/7');
    await within(await waitFor(jobPage)).findByText('Seen');
    // The link's encoding is a query of its own, so its absence means something only once every query has settled.
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(within(bar()).queryByRole('link', { name: 'Tailor Resume in PostingFit' })).toBeNull();
  });
});

describe("a sibling in a job's ghost check", () => {
  /** The signal as core writes it, for `count` earlier listings. */
  const sibling = (count: number) => {
    const jobs = Array.from({ length: count }, (_, i) => ({
      id: 11 + i,
      title: `Frontend Engineer ${i + 1}`,
    }));
    const detail = jobs.map((job) => `#${job.id} ${job.title}`).join(', ');
    return { id: 'sibling' as const, detail, jobs, ...(count > 1 && { count }) };
  };
  const withSignals = (signals: GhostAssessment['signals']): JobDetail => ({
    ...DETAIL,
    ghost: { verdict: 'ghost', signals },
  });
  /** The Ghost check fact: its label with the button under it, and its value beside. */
  const ghostCheck = async () =>
    (await within(await waitFor(jobPage)).findByText('Ghost check')).closest('div') as HTMLElement;
  const linkNames = (check: HTMLElement) =>
    within(check)
      .getAllByRole('link')
      .map((link) => link.textContent);

  // Three lines at most: two listings and the button, until the rest is asked for.
  it('links two earlier listings, and the rest behind a button', async () => {
    fetchJob.mockResolvedValue(withSignals([sibling(4)]));
    at('/jobs/7');
    const check = await ghostCheck();
    expect(linkNames(check)).toEqual(['#11 Frontend Engineer 1', '#12 Frontend Engineer 2']);
    const more = within(check).getByRole('button', { name: 'Show all 4' });
    expect(more.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(more);

    expect(linkNames(check)).toHaveLength(4);
    const fewer = within(check).getByRole('button', { name: 'Show fewer' });
    expect(fewer.getAttribute('aria-expanded')).toBe('true');
  });

  it('asks the model from the fact, and shows its answer among the signals', async () => {
    checkGhost.mockResolvedValue({
      verdict: 'ghost',
      signals: [
        { id: 'reposted', detail: 'Reposted 2 hours ago' },
        { id: 'model', detail: 'Hires for an unnamed client.', says: 'ghost' },
      ],
    });
    at('/jobs/7');
    const check = await ghostCheck();

    fireEvent.click(within(check).getByRole('button', { name: 'Check with AI' }));

    expect(
      await within(check).findByText('AI says likely ghost: Hires for an unnamed client.'),
    ).toBeTruthy();
    expect(checkGhost).toHaveBeenCalledWith(7);
  });

  it('shows why the model gave no answer', async () => {
    checkGhost.mockRejectedValue(new Error('openrouter 429: slow down'));
    at('/jobs/7');
    const check = await ghostCheck();

    fireEvent.click(within(check).getByRole('button', { name: 'Check with AI' }));

    expect(await within(check).findByText('openrouter 429: slow down')).toBeTruthy();
  });

  it('shows three listings whole, with no button', async () => {
    fetchJob.mockResolvedValue(withSignals([sibling(3)]));
    at('/jobs/7');
    const check = await ghostCheck();
    expect(linkNames(check)).toHaveLength(3);
    expect(within(check).queryByRole('button', { name: /Show/ })).toBeNull();
  });

  // A listing opens over the list like the job did, one more step from it in history.
  it('opens a listing over the list, and Back to list still returns there', async () => {
    fetchJob.mockImplementation((id: number) =>
      Promise.resolve(
        id === 11
          ? { ...DETAIL, id, title: 'Frontend Engineer 1', ghost: null }
          : withSignals([sibling(1)]),
      ),
    );
    at(`/${ALL}`);
    fireEvent.click(await screen.findByRole('link', { name: 'Frontend Engineer' }));
    const listing = within(await ghostCheck()).getByRole('link', {
      name: '#11 Frontend Engineer 1',
    });
    expect(listing.getAttribute('href')).toBe(`/jobs/11${ALL}`);

    fireEvent.click(listing);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Frontend Engineer 1' }),
    ).toBeTruthy();
    expect(where()).toBe(`/jobs/11${ALL}`);
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }));
    await waitFor(() => expect(within(landmark()).queryByRole('table')).not.toBeNull());
    expect(where()).toBe(`/${ALL}`);
  });

  // The v6 migration leaves a sibling whose text it could not read back as listings.
  it('shows a sibling with no listings as its text', async () => {
    fetchJob.mockResolvedValue(withSignals([{ id: 'sibling', detail: '#4 Engineer, #12 Team' }]));
    at('/jobs/7');
    const check = await ghostCheck();
    expect(within(check).getByText('Same role listed before: #4 Engineer, #12 Team')).toBeTruthy();
    expect(within(check).queryByRole('link')).toBeNull();
  });
});
