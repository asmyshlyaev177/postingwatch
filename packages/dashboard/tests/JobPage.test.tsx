// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { htmlToMarkdown } from '@postingwatch/core/html-markdown';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { setupIntersectionMocking } from 'react-intersection-observer/test-utils';
import React from 'react';

import type { GhostAssessment, Job, JobDetail, JobEvent } from '#src/api.js';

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
    facts: {
      url: JOB.url,
      site: JOB.site,
      title: 'Frontend Engineer',
      company: 'Acme',
      // Markdown, as the fetcher writes it. The raw <b> is scraped markup: text, never an element.
      description: '## What you will do\n\n-   Build <b>fast</b> UIs.\n-   Own **checkout**.',
      text: 'Frontend Engineer\nAcme\nBuild fast UIs\nApply',
      location: 'Remote, EU',
      workTypes: ['on-site', 'remote'],
    },
  };
  return { JOB, DETAIL };
});

const fetchJob = vi.fn();
const checkGhost = vi.fn();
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
    for (const saved of [
      'Acme · www.linkedin.com',
      'Remote, EU',
      'on-site or remote',
      '2 days ago',
    ]) {
      expect(within(page).getByText(saved)).toBeTruthy();
    }
    expect(within(page).getByText('pending')).toBeTruthy();
    // The list shows the signals only as a tooltip, which a phone cannot open.
    expect(within(page).getByText('reposted: Reposted 2 hours ago')).toBeTruthy();

    for (const url of JOB.urls) {
      const link = within(page).getByRole('link', { name: url });
      expect(link.getAttribute('href')).toBe(url);
      expect(link.getAttribute('target')).toBe('_blank');
    }
    // The description is the posting; the page text around it is not shown.
    expect(within(page).queryByText('Page text')).toBeNull();
    expect(page.textContent).not.toContain('Build fast UIs\nApply');
  });

  /** Each description list's terms, in order: the key facts first, then the rest of the record. */
  const factLists = (page: HTMLElement) =>
    [...page.querySelectorAll('dl')].map((dl) =>
      [...dl.querySelectorAll('dt')].map((dt) => dt.firstChild?.textContent),
    );

  // The heading is in the body, over the facts a reader checks first; the header bar carries
  // a copy of it, on one line, for while the description scrolls.
  it('leads with the title, then posted, location and seen, and names the job in the bar too', async () => {
    at('/jobs/7');
    const page = await waitFor(jobPage);
    const title = await within(page).findByRole('heading', { level: 1, name: 'Frontend Engineer' });
    expect(within(page).getAllByRole('heading')[0]).toBe(title);
    const bar = screen.getByRole('link', { name: 'Back to list' }).closest('header')!;
    expect(within(bar).getByText('Frontend Engineer')).toBeTruthy();
    expect(within(bar).queryByRole('heading')).toBeNull();
    expect(factLists(page)).toEqual([
      ['Posted', 'Location', 'Seen'],
      ['Work type', 'Ghost check', 'Also at'],
    ]);
  });

  it('leaves a key fact out when the job has nothing for it', async () => {
    fetchJob.mockResolvedValue({
      ...DETAIL,
      posted: null,
      facts: { ...DETAIL.facts, location: undefined },
    });
    at('/jobs/7');
    const page = await waitFor(jobPage);
    await within(page).findByText('Seen');
    expect(factLists(page)[0]).toEqual(['Seen']);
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
      within(page)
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
    expect(await within(await waitFor(jobPage)).findByText('pending')).toBeTruthy();
    fetchJob.mockResolvedValue({ ...DETAIL, status: 'passed' });

    push({ type: 'upsert', job: { ...JOB, status: 'passed' } });

    expect(await within(jobPage()).findByText('sent')).toBeTruthy();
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

describe('the address in the list', () => {
  it('has a column of its own and opens the posting itself, in a new tab', async () => {
    at('/');
    const title = await screen.findByRole('link', { name: 'Frontend Engineer' });
    // Shown without the scheme, which a narrow column cannot spare; the link keeps it.
    const address = screen.getByRole('link', { name: 'linkedin.com/jobs/view/7/' });
    expect(address.closest('td')?.dataset.label).toBe('URL');
    expect(title.closest('td')?.dataset.label).toBe('Title');
    expect(address.getAttribute('href')).toBe(JOB.url);
    expect(address.getAttribute('target')).toBe('_blank');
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
      await within(check).findByText('model: likely ghost: Hires for an unnamed client.'),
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
    expect(within(check).getByText('sibling: #4 Engineer, #12 Team')).toBeTruthy();
    expect(within(check).queryByRole('link')).toBeNull();
  });
});
