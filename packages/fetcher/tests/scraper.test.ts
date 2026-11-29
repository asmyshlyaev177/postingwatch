import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the browser module — no real CDP in unit tests
vi.mock('#src/browser.js', () => ({
  extractPageContent: vi.fn(),
  forEachPageParallel: vi.fn(),
  resolveCdpEndpoint: vi.fn(),
  closeAllTabs: vi.fn().mockResolvedValue(undefined),
  clearCdpEndpointCache: vi.fn(),
  rotateSearchProfile: vi.fn(),
}));

// The API is the only thing the fetcher writes to: every link check and every
// submission goes through it.
vi.mock('#src/client.js', () => ({
  checkApi: vi.fn().mockResolvedValue(undefined),
  filterLinks: vi.fn(),
  submitJob: vi.fn(),
  knownUrls: vi.fn().mockResolvedValue([]),
  recordListPages: vi.fn(),
}));

// Boards with an http detail source read their postings over plain HTTP, with no browser.
vi.mock('#src/http-page.js', () => ({ fetchPageHttp: vi.fn() }));

// Mock debug log — no file I/O
vi.mock('@postingwatch/core/debug', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: vi.fn(<T>(_site: string, fn: () => T) => fn()),
  currentSite: vi.fn(() => undefined),
  getRunId: vi.fn(() => 'test-run'),
  getLogPath: vi.fn(() => '/dev/null'),
  startRun: vi.fn(() => 'test-run'),
  newRunId: vi.fn(() => 'test-run'),
  closeLog: vi.fn(),
}));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as fmt from '@postingwatch/core/log-formats';
import { log, logEvent } from '@postingwatch/core/debug';
import { factsFromPage, runAllSites, scrapeSite } from '#src/scraper.js';
import * as api from '#src/client.js';
import { config } from '@postingwatch/core/config';
import { SETTINGS } from '@postingwatch/core/settings-registry';
import * as browserMod from '#src/browser.js';
import * as httpPage from '#src/http-page.js';
import { getHandler } from '#src/handlers/index.js';
import type { SiteHandler } from '#src/handlers/index.js';
import { LIST_SOURCE, DETAIL_SOURCE } from '#src/handlers/types.js';
import type { DetailSource, ListSource } from '#src/handlers/types.js';
import { linkedinSearchHandler } from '#src/handlers/linkedin.js';
import { atsHandler, __testing as atsTesting } from '#src/handlers/ats.js';
import { providerByName } from '#src/ats/providers.js';
import type { JobFacts, SiteConfig } from '@postingwatch/core/types';

const extractPageContent = vi.mocked(browserMod.extractPageContent);
const forEachPageParallel = vi.mocked(browserMod.forEachPageParallel);
const clearCdpEndpointCache = vi.mocked(browserMod.clearCdpEndpointCache);
const fetchPageHttp = vi.mocked(httpPage.fetchPageHttp);
const filterLinks = vi.mocked(api.filterLinks);
const submitJob = vi.mocked(api.submitJob);
const recordListPages = vi.mocked(api.recordListPages);

const JOB_URL = 'https://example.com/jobs/12345';
const BODY =
  'React developer — senior level — remote — posted 2 days ago. ' +
  'Build customer-facing dashboards in React and TypeScript. '.repeat(20);

function makeSite(overrides: Partial<SiteConfig> = {}): SiteConfig {
  return {
    url: 'https://example.com/jobs',
    name: 'example',
    key: 'example',
    selector: 'body',
    waitMs: 0,
    enabled: true,
    ...overrides,
  };
}

const submitted = (): JobFacts[] => submitJob.mock.calls.map((c) => c[0]);
const fetchedBatches = () =>
  forEachPageParallel.mock.calls.map((c) => (c as [string[], ...unknown[]])[0]);

/** Serve `pages` (url → text/meta) through the parallel detail fetcher. */
function servePages(
  pages: Record<string, { text: string; title?: string; date?: string; html?: string }>,
) {
  forEachPageParallel.mockImplementation(async (urls, _options, callback) => {
    for (const url of urls) {
      const page = pages[url] ?? { text: '' };
      await callback(url, page.text, {
        title: page.title ?? '',
        date: page.date ?? '',
        resolvedUrl: url,
        html: page.html ?? '',
      });
    }
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  // A vendor posting's apply form is asked over the network; no test here may reach it.
  vi.stubGlobal('fetch', async () => new Response('Not Found', { status: 404 }));
  vi.mocked(browserMod.resolveCdpEndpoint).mockResolvedValue({ host: '127.0.0.1', port: 9222 });
  vi.mocked(browserMod.closeAllTabs).mockResolvedValue(undefined);
  // The API says everything is new, and accepts everything.
  filterLinks.mockImplementation(async (urls) => ({ unseen: urls }));
  recordListPages.mockResolvedValue(undefined);
  submitJob.mockResolvedValue({
    status: 'queued',
    id: 1,
    ghost: { verdict: 'clear', signals: [] },
  });

  extractPageContent.mockResolvedValue({
    text: 'React developer job posting',
    html: '<html><body><a href="/jobs/12345">Job</a></body></html>',
    currentUrl: 'https://example.com/jobs',
    links: [JOB_URL],
    wall: null,
  });
  servePages({
    [JOB_URL]: {
      text: BODY,
      title: 'Senior React Developer',
      date: '2 days ago',
      html: '<html><body>Senior React Developer</body></html>',
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('a board whose postings are read over plain HTTP', () => {
  const site = () => makeSite({ url: 'https://www.arbeitnow.com/jobs', name: 'www.arbeitnow.com' });
  const postingUrl = 'https://www.arbeitnow.com/jobs/companies/acme/frontend-engineer';
  const serve = (status: number, title: string, text: string) =>
    fetchPageHttp.mockResolvedValue({
      status,
      title,
      text,
      html: `<html><head><title>${title}</title></head><body><p>${text}</p></body></html>`,
      resolvedUrl: postingUrl,
    });

  beforeEach(() => {
    extractPageContent.mockResolvedValue({
      text: 'Frontend jobs',
      html: `<a href="${postingUrl}">Frontend Engineer</a>`,
      currentUrl: site().url,
      links: [postingUrl],
      wall: null,
    });
  });

  it('stores a wall that answers 503 as a wall, as the browser path does', async () => {
    // Wordfence's block page, served 503 like an outage (e2e bot-walls scenario).
    serve(
      503,
      'Your access to this site has been limited by the site owner',
      'Your access to this service has been limited. (HTTP response code 503) ' +
        'Generated by Wordfence at Tue, 29 Sep 2026 13:40:07 GMT.',
    );

    await scrapeSite(site());

    expect(submitted().map((f) => f.botWall)).toEqual(['block']);
  });

  it('leaves an outage page for the next fetch', async () => {
    serve(
      503,
      'Error',
      "Error 503 Service Unavailable We're a little lost in the weeds right now.",
    );

    await scrapeSite(site());

    expect(submitted()).toEqual([]);
  });
});

describe('a Telegram channel', () => {
  const line = 'https://t.me/s/cobalt_heron_jobs';
  const page = fs.readFileSync(
    path.join(import.meta.dirname, 'fixtures/telegram-channel.html'),
    'utf8',
  );
  const saved = { maxAgeDays: config.maxAgeDays, blacklistedUrls: config.blacklistedUrls };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-27T12:00:00Z'));
    Object.assign(config, { maxAgeDays: 3, blacklistedUrls: SETTINGS.blacklistedUrls.default });
    vi.stubGlobal('fetch', async (url: URL | string) =>
      String(url).startsWith(line)
        ? new Response(page)
        : new Response('Not Found', { status: 404 }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.assign(config, saved);
  });

  it('submits each recent message with text as a posting, past the t.me blacklist entry', async () => {
    const result = await scrapeSite(makeSite({ url: line, name: 't.me' }));
    expect(forEachPageParallel).not.toHaveBeenCalled();
    expect(result.submitted).toBe(2);
    expect(submitted().map((f) => f.url)).toEqual([
      'https://t.me/cobalt_heron_jobs/102',
      'https://t.me/cobalt_heron_jobs/104',
    ]);
    expect(submitted()[0]).toMatchObject({
      handler: 'telegram',
      posted: '2026-11-26T08:00:00+00:00',
    });
    expect(submitted()[0].title ?? '').toBe('');
  });
});

describe('a handler that fetches its own list and detail content', () => {
  const site = () => makeSite({ url: 'https://ats.local/boards', name: 'ats.local' });
  const jobUrl = 'https://job-boards.greenhouse.io/acme/jobs/1';
  const atsFeed = atsHandler.listSource as Extract<ListSource, { kind: typeof LIST_SOURCE.feed }>;
  const atsCache = atsHandler.detailSource as Extract<
    DetailSource,
    { kind: typeof DETAIL_SOURCE.cached }
  >;

  it('never navigates and never fetches a detail page, and submits its own facts', async () => {
    vi.spyOn(atsFeed, 'fetchLinks').mockResolvedValue([jobUrl]);
    vi.spyOn(atsCache, 'read').mockResolvedValue({
      text: BODY,
      title: 'Senior React Developer',
      company: 'Acme',
      posted: '2026-09-01',
      description: BODY,
    });

    const result = await scrapeSite(site());

    expect(extractPageContent).not.toHaveBeenCalled();
    expect(forEachPageParallel).not.toHaveBeenCalled();
    expect(result.submitted).toBe(1);
    expect(submitted()[0]).toMatchObject({
      url: jobUrl,
      site: 'ats.local',
      title: 'Senior React Developer',
      company: 'Acme',
      posted: '2026-09-01',
      description: BODY,
    });
  });

  // A feed posting waits on its vendor's form now, so one slow vendor must not hold the rest.
  it("reads each feed posting's apply form, several at a time", async () => {
    const urls = [1, 2, 3].map((n) => `https://job-boards.greenhouse.io/acme/jobs/${n}`);
    vi.spyOn(atsFeed, 'fetchLinks').mockResolvedValue(urls);
    vi.spyOn(atsCache, 'read').mockResolvedValue({ text: BODY, description: BODY });
    const form = {
      questions: [
        {
          label: 'Are you based in Canada?',
          required: true,
          fields: [{ name: 'question_1', type: 'multi_value_single_select', values: [] }],
        },
      ],
    };
    let inFlight = 0;
    let mostInFlight = 0;
    vi.stubGlobal('fetch', async () => {
      mostInFlight = Math.max(mostInFlight, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight--;
      return new Response(JSON.stringify(form), { status: 200 });
    });

    const result = await scrapeSite(site());

    expect(result.submitted).toBe(3);
    expect(submitted().map((f) => f.applyQuestions)).toEqual(
      Array(3).fill([{ label: 'Are you based in Canada?', isRequired: true }]),
    );
    expect(mostInFlight).toBeGreaterThan(1);
  });

  it('asks the API about each canonical link once, whatever its query string', async () => {
    const otherShape = 'https://job-boards.greenhouse.io/acme/careers/1-dev';
    vi.spyOn(atsFeed, 'fetchLinks').mockResolvedValue([jobUrl, `${jobUrl}?gh_src=x`, otherShape]);
    filterLinks.mockResolvedValue({ unseen: [] });
    await scrapeSite(site());
    expect(filterLinks).toHaveBeenCalledWith([jobUrl, otherShape]);
  });

  it('reports no error when the rotation found nothing', async () => {
    vi.spyOn(atsFeed, 'fetchLinks').mockResolvedValue([]);
    const result = await scrapeSite(site());
    expect(result.error).toBeUndefined();
    expect(result.submitted).toBe(0);
    // Silence is not a broken parser: no linkStats leaves site health alone.
    expect(result.linkStats).toBeUndefined();
  });

  // 2026-10-03: no ATS posting carried either, so the place rules never applied
  // and hybrid postings in Hamburg and Berlin passed.
  it("submits the vendor's work type and place, which the rendered page cannot carry", async () => {
    const [job] = providerByName('ashby')!.parse(
      {
        jobs: [
          {
            title: 'Senior Product Engineer',
            jobUrl: 'https://jobs.ashbyhq.com/acme/1',
            workplaceType: 'Hybrid',
            isRemote: true,
            location: 'Dublin',
            publishedAt: '2026-09-26T09:00:00.000+00:00',
            descriptionHtml: `<p>${BODY}</p>`,
          },
        ],
      },
      'acme',
    );
    atsTesting.jobsByUrl.set(job.url, job);
    vi.spyOn(atsFeed, 'fetchLinks').mockResolvedValue([job.url]);
    try {
      await scrapeSite(site());
    } finally {
      atsTesting.jobsByUrl.clear();
    }
    expect(submitted()[0]).toMatchObject({
      url: job.url,
      workTypes: ['hybrid'],
      location: 'Dublin',
    });
  });
});

describe('a feed whose job-site line is its query', () => {
  const line =
    'https://jobsearch.api.jobtechdev.se/search?q=Frontend&published-after=4320&sort=pubdate-desc&limit=100';
  const payload = fs.readFileSync(
    path.join(import.meta.dirname, 'fixtures/platsbanken-search.json'),
    'utf8',
  );

  it('asks the line it was given and submits the postings from that one answer', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return url === line ? new Response(payload) : new Response('Not Found', { status: 404 });
    });

    const result = await scrapeSite(makeSite({ url: line, name: 'jobsearch.api.jobtechdev.se' }));

    expect(asked).toEqual([line]);
    expect(extractPageContent).not.toHaveBeenCalled();
    expect(result.submitted).toBe(4);
    expect(submitted()).toContainEqual(
      expect.objectContaining({
        url: 'https://arbetsformedlingen.se/platsbanken/annonser/31579915',
        workTypes: ['remote'],
      }),
    );
  });
});

describe('scrapeSite', () => {
  it('submits the facts of every fetched page', async () => {
    const result = await scrapeSite(makeSite());
    expect(result.submitted).toBe(1);
    expect(filterLinks).toHaveBeenCalledWith([JOB_URL]);
    expect(submitted()).toEqual([
      {
        url: JOB_URL,
        site: 'example',
        handler: 'generic',
        text: BODY,
        title: 'Senior React Developer',
        posted: '2 days ago',
      },
    ]);
    expect(result.linkStats).toEqual({ links: 1, jobLinks: 1 });
  });

  it('fetches nothing the API already knows', async () => {
    filterLinks.mockResolvedValue({ unseen: [] });
    const result = await scrapeSite(makeSite());
    expect(forEachPageParallel).not.toHaveBeenCalled();
    expect(result.submitted).toBe(0);
  });

  it('submits an empty detail page as empty, so the classifier records the drop', async () => {
    servePages({});
    const result = await scrapeSite(makeSite());
    expect(result.submitted).toBe(1);
    expect(submitted()).toEqual([{ url: JOB_URL, site: 'example', text: '' }]);
  });

  it('caps detail fetches per site, leaving the rest reserved for the API to record', async () => {
    const original = config.maxDetailFetches;
    config.maxDetailFetches = 1;
    try {
      extractPageContent.mockResolvedValue({
        text: 'React jobs',
        html: `<html><body><a href="/jobs/1111">A</a><a href="/jobs/2222">B</a></body></html>`,
        currentUrl: 'https://example.com/jobs',
        links: [],
        wall: null,
      });
      await scrapeSite(makeSite());
      expect(fetchedBatches()).toEqual([['https://example.com/jobs/1111']]);
    } finally {
      config.maxDetailFetches = original;
    }
  });

  it('returns authRequired when redirected to a login page', async () => {
    extractPageContent.mockResolvedValue({
      text: 'Sign in to your account. Please log in to continue.',
      html: '',
      currentUrl: 'https://example.com/login',
      links: [],
      wall: null,
    });
    const result = await scrapeSite(makeSite());
    expect(result.authRequired).toBe(true);
    expect(result.submitted).toBe(0);
  });

  it.each(['challenge', 'block'] as const)('returns botBlocked on a bot %s', async (kind) => {
    extractPageContent.mockResolvedValue({
      text: 'Just a moment...',
      html: '',
      currentUrl: 'https://example.com/jobs',
      links: [],
      wall: { kind, evidence: '"just a moment" + HTTP 403' },
    });
    const result = await scrapeSite(makeSite());
    expect(result.botBlocked).toBe(true);
    expect(result.submitted).toBe(0);
  });

  it('reads a walled list page with an empty body as walled, not as empty', async () => {
    // DataDome's page body is empty; its frame host is the only sign of it.
    extractPageContent.mockResolvedValue({
      text: '',
      html: '',
      currentUrl: 'https://example.com/jobs',
      links: [],
      wall: { kind: 'challenge', evidence: '"captcha-delivery.com"' },
    });
    const result = await scrapeSite(makeSite());
    expect(result.botBlocked).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it.each(['challenge', 'block'] as const)(
    'submits a detail page behind a bot %s as such, so the drop is recorded',
    async (botWall) => {
      forEachPageParallel.mockImplementation(async (_urls, _options, callback) => {
        await callback(JOB_URL, '', {
          title: '',
          date: '',
          resolvedUrl: JOB_URL,
          botWall,
          html: '',
        });
      });
      await scrapeSite(makeSite());
      expect(submitted()).toEqual([{ url: JOB_URL, site: 'example', text: '', botWall }]);
    },
  );

  it('returns an error result on unexpected exceptions', async () => {
    extractPageContent.mockRejectedValue(new Error('CDP disconnected'));
    const result = await scrapeSite(makeSite());
    expect(result.error).toContain('CDP disconnected');
    expect(result.submitted).toBe(0);
  });

  it('returns an error result when the API refuses a link check', async () => {
    filterLinks.mockRejectedValue(new Error('PostingWatch API POST /api/links → 500'));
    const result = await scrapeSite(makeSite());
    expect(result.error).toMatch(/500/);
  });

  it('uses the Greenhouse handler for greenhouse.io URLs', async () => {
    extractPageContent.mockResolvedValue({
      text: 'React jobs',
      html: `<html><body>
        <a href="https://job-boards.greenhouse.io/acme/jobs/7925966">Job A</a>
        <a href="/dashboard">Nav</a>
      </body></html>`,
      currentUrl: 'https://my.greenhouse.io/jobs',
      links: [],
      wall: null,
    });
    servePages({
      'https://job-boards.greenhouse.io/acme/jobs/7925966': {
        text: 'React developer job',
        title: 'React Developer',
        date: '1 day ago',
        html: '<html><body>React Developer job</body></html>',
      },
    });

    const result = await scrapeSite(makeSite({ url: 'https://my.greenhouse.io/jobs?query=react' }));
    const [fetchedUrls] = fetchedBatches();
    expect(fetchedUrls).toContain('https://job-boards.greenhouse.io/acme/jobs/7925966');
    expect(fetchedUrls).not.toContain('https://my.greenhouse.io/dashboard');
    expect(result.submitted).toBe(1);
  });

  it('uses links from interactiveExtract when handler has no parseListPageLinks (LinkedIn fix)', async () => {
    // linkedinSearchHandler has interactiveExtract but no parseListPageLinks.
    // The job URLs come back in `links` from extractPageContent — scraper must use them.
    extractPageContent.mockResolvedValue({
      text: 'LinkedIn jobs page',
      html: '<html><body>LinkedIn SPA — no static job links</body></html>',
      currentUrl: 'https://www.linkedin.com/jobs/search-results/?keywords=react',
      links: [
        'https://www.linkedin.com/jobs/view/1111111111/',
        'https://www.linkedin.com/jobs/view/2222222222/',
      ],
      wall: null,
    });
    servePages({
      'https://www.linkedin.com/jobs/view/1111111111/': {
        text: 'Remote React developer role',
        title: 'React Developer',
        date: '1 day ago',
        html: '<html><body><h1>React Developer</h1></body></html>',
      },
    });

    const result = await scrapeSite(
      makeSite({ url: 'https://www.linkedin.com/jobs/search-results/?keywords=react' }),
    );

    const [fetchedUrls] = fetchedBatches();
    expect(fetchedUrls).toContain('https://www.linkedin.com/jobs/view/1111111111/');
    expect(fetchedUrls).toContain('https://www.linkedin.com/jobs/view/2222222222/');
    // The second page came back empty and is submitted as such.
    expect(result.submitted).toBe(2);
    expect(submitted().map((f) => f.text.length > 0)).toEqual([true, false]);
  });

  it('clears CDP endpoint cache after a WebSocket error so the next site can reconnect', async () => {
    extractPageContent.mockRejectedValue(new Error('WebSocket is not open: readyState 3 (CLOSED)'));
    const result = await scrapeSite(makeSite());
    expect(result.error).toMatch(/WebSocket is not open/);
    expect(clearCdpEndpointCache).toHaveBeenCalledOnce();
  });

  it('does not clear CDP cache for non-WebSocket errors', async () => {
    extractPageContent.mockRejectedValue(new Error('Network timeout'));
    await scrapeSite(makeSite());
    expect(clearCdpEndpointCache).not.toHaveBeenCalled();
  });
});

// A sweep result that is a list, not a posting: jobvector.de's "13 Full Stack Entwickler
// Jobs" reached the model on 2026-10-09, which called it a job. A page whose URL names no
// posting and that links several is read as a listing: its postings are fetched, it is not.
describe('a detail page that turns out to be a list', () => {
  const SEARCH = 'https://www.linkedin.com/jobs/search-results/?keywords=react';
  const LIST_URL = 'https://jobs.example.com/jobs/frontend/';
  const LISTED = [3001, 3002, 3003].map((id) => `https://jobs.example.com/jobs/${id}`);
  const listHtml = (urls: string[]) =>
    `<html><body><h1>Frontend jobs</h1><ul>${urls
      .map((u) => `<li><a href="${u}">Job</a></li>`)
      .join('')}</ul></body></html>`;
  const posting = (title: string) => ({ text: BODY, title, html: `<h1>${title}</h1>` });
  const events = () => vi.mocked(logEvent).mock.calls.map((c) => c[0]);

  // The LinkedIn search handler trusts the links it is handed, as the Google sweep does.
  beforeEach(() => {
    extractPageContent.mockResolvedValue({
      text: 'results',
      html: '<html><body>results</body></html>',
      currentUrl: SEARCH,
      links: [LIST_URL, JOB_URL],
      wall: null,
    });
  });

  it('fetches and submits the postings it links, and never the list itself', async () => {
    servePages({
      [LIST_URL]: { text: 'Frontend jobs: 3 open positions', html: listHtml(LISTED) },
      [JOB_URL]: posting('Senior React Developer'),
      [LISTED[0]]: posting('Frontend Engineer'),
      [LISTED[1]]: posting('React Developer'),
      [LISTED[2]]: posting('UI Engineer'),
    });
    const result = await scrapeSite(makeSite({ url: SEARCH }));

    expect(fetchedBatches()).toEqual([[LIST_URL, JOB_URL], LISTED]);
    expect(filterLinks).toHaveBeenNthCalledWith(2, LISTED);
    expect(submitted().map((f) => f.url)).toEqual([JOB_URL, ...LISTED]);
    expect(result.submitted).toBe(4);
    expect(events()).toContain('scraperListPage');
  });

  // Re-reading a list page led only to postings already read (measured in fetcher/src/CLAUDE.md).
  it('puts the list itself on record once, and still fetches what it lists', async () => {
    servePages({
      [LIST_URL]: { text: 'Frontend jobs: 3 open positions', html: listHtml(LISTED) },
      [JOB_URL]: posting('Senior React Developer'),
      ...Object.fromEntries(LISTED.map((u) => [u, posting('Frontend Engineer')])),
    });
    await scrapeSite(makeSite({ url: SEARCH }));

    expect(recordListPages).toHaveBeenCalledExactlyOnceWith([LIST_URL]);
    expect(submitted().map((f) => f.url)).toEqual([JOB_URL, ...LISTED]);
  });

  it('carries on when the list cannot be put on record, and warns', async () => {
    recordListPages.mockRejectedValue(new Error('PostingWatch API POST /api/list-pages → 500'));
    servePages({
      [LIST_URL]: { text: 'Frontend jobs: 3 open positions', html: listHtml(LISTED) },
      [JOB_URL]: posting('Senior React Developer'),
      ...Object.fromEntries(LISTED.map((u) => [u, posting('Frontend Engineer')])),
    });
    const result = await scrapeSite(makeSite({ url: SEARCH }));

    expect(result.submitted).toBe(4);
    expect(vi.mocked(logEvent).mock.calls).toContainEqual([
      'scraperWarnListPageNotRecorded',
      { url: LIST_URL, error: 'PostingWatch API POST /api/list-pages → 500' },
      expect.any(String),
      'warn',
    ]);
  });

  it('keeps a slug-only posting that links a couple of other jobs as the posting it is', async () => {
    const slugPosting = 'https://jobs.example.com/careers/senior-frontend-engineer';
    extractPageContent.mockResolvedValue({
      text: 'results',
      html: '',
      currentUrl: SEARCH,
      links: [slugPosting],
      wall: null,
    });
    servePages({
      [slugPosting]: {
        text: BODY,
        title: 'Senior Frontend Engineer',
        html: listHtml(LISTED.slice(0, 2)),
      },
    });
    await scrapeSite(makeSite({ url: SEARCH }));

    expect(fetchedBatches()).toEqual([[slugPosting]]);
    expect(submitted().map((f) => f.url)).toEqual([slugPosting]);
    expect(events()).not.toContain('scraperListPage');
    expect(recordListPages).not.toHaveBeenCalled();
  });

  // euremotejobs.com/job/staff-fullstack-engineer/ was read as a listing on every run for
  // three days (2026-10-17..20), never classified: its slug names no id and it links 4 jobs.
  it('keeps a slug-only posting that declares a JobPosting, however many jobs it links', async () => {
    const slugPosting = 'https://jobs.example.com/job/staff-fullstack-engineer/';
    const jsonLd = (type: unknown) =>
      `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage' }, { '@type': type, title: 'Staff Fullstack Engineer' }] })}</script>`;
    extractPageContent.mockResolvedValue({
      text: 'results',
      html: '',
      currentUrl: SEARCH,
      links: [slugPosting],
      wall: null,
    });
    servePages({
      [slugPosting]: {
        text: BODY,
        title: 'Staff Fullstack Engineer',
        html: `${jsonLd(['JobPosting'])}${listHtml(LISTED)}`,
      },
    });
    await scrapeSite(makeSite({ url: SEARCH }));

    expect(fetchedBatches()).toEqual([[slugPosting]]);
    expect(submitted().map((f) => f.url)).toEqual([slugPosting]);
    expect(events()).not.toContain('scraperListPage');
  });

  it('never reads a page whose URL names a posting as a list, however many jobs it links', async () => {
    servePages({
      [LIST_URL]: posting('A real posting at an odd address'),
      [JOB_URL]: {
        text: BODY,
        title: 'Senior React Developer',
        html: listHtml([...LISTED, ...LISTED.map((u) => `${u}1`)]),
      },
    });
    await scrapeSite(makeSite({ url: SEARCH }));

    expect(fetchedBatches()).toEqual([[LIST_URL, JOB_URL]]);
    expect(submitted().map((f) => f.url)).toEqual([LIST_URL, JOB_URL]);
  });

  const withBudget = async <T>(budget: number, run: () => Promise<T>): Promise<T> => {
    const original = config.maxDetailFetches;
    config.maxDetailFetches = budget;
    try {
      return await run();
    } finally {
      config.maxDetailFetches = original;
    }
  };
  const serveList = () =>
    servePages({
      [LIST_URL]: { text: 'Frontend jobs', html: listHtml(LISTED) },
      [JOB_URL]: posting('Senior React Developer'),
      ...Object.fromEntries(LISTED.map((u) => [u, posting('Frontend Engineer')])),
    });

  it("charges the list's postings to the site's detail budget, and leaves the list unread", async () => {
    serveList();
    await withBudget(2, () => scrapeSite(makeSite({ url: SEARCH })));
    expect(fetchedBatches()).toEqual([[LIST_URL, JOB_URL]]);
    expect(submitted().map((f) => f.url)).toEqual([JOB_URL]);
    expect(recordListPages).not.toHaveBeenCalled();
  });

  // On record, the link check skips the list for days, so a posting the budget cut would be lost.
  it('records a list only once the budget took every posting it led to', async () => {
    serveList();
    await withBudget(4, () => scrapeSite(makeSite({ url: SEARCH })));
    expect(fetchedBatches()).toEqual([[LIST_URL, JOB_URL], LISTED.slice(0, 2)]);
    expect(recordListPages).not.toHaveBeenCalled();

    vi.clearAllMocks();
    await withBudget(5, () => scrapeSite(makeSite({ url: SEARCH })));
    expect(fetchedBatches()).toEqual([[LIST_URL, JOB_URL], LISTED]);
    expect(recordListPages).toHaveBeenCalledExactlyOnceWith([LIST_URL]);
  });

  it('records a list whose postings are all on record already, fetching none of them', async () => {
    filterLinks.mockImplementation(async (urls) => ({
      unseen: urls.filter((u) => !LISTED.includes(u)),
    }));
    serveList();
    await scrapeSite(makeSite({ url: SEARCH }));
    expect(fetchedBatches()).toEqual([[LIST_URL, JOB_URL]]);
    expect(recordListPages).toHaveBeenCalledExactlyOnceWith([LIST_URL]);
  });
});

// The sweep covers every target whichever line named it, so a second line would only repeat it.
describe('a second Google line in the job sites', () => {
  const GOOGLE = 'https://www.google.com/search?q=react';
  const SECOND = 'https://www.google.com/search?q=vue';
  const sites = [GOOGLE, SECOND, 'https://example.com/jobs'].map((url) =>
    makeSite({ url, name: new URL(url).hostname }),
  );
  let dataDir: string;
  const originalDataDir = config.dataDir;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-scraper-'));
    config.dataDir = dataDir;
    extractPageContent.mockImplementation(async (url) => ({
      text: 'results',
      html: '',
      currentUrl: url,
      links: [],
      wall: null,
    }));
  });
  afterEach(() => {
    config.dataDir = originalDataDir;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('is dropped with a warning naming it: no navigation, no result', async () => {
    const results = await runAllSites(sites);

    expect(results.map((r) => r.site.url)).toEqual([GOOGLE, 'https://example.com/jobs']);
    expect(extractPageContent).toHaveBeenCalledTimes(2);
    expect(vi.mocked(log)).toHaveBeenCalledWith(expect.stringContaining(SECOND), 'warn');
  });
});

describe('workatastartup when its login has lapsed', () => {
  const DIRECTORY =
    'https://www.workatastartup.com/companies?remote=only&role=eng&sortBy=created_desc';
  const JOB = 'https://www.workatastartup.com/jobs/54769774';
  const site = () => makeSite({ url: DIRECTORY, name: 'www.workatastartup.com' });
  const listPage = (currentUrl: string) => ({
    text: 'Startup jobs at YC companies',
    html: `<html><body><a href="${JOB}">Featured role</a></body></html>`,
    currentUrl,
    links: [],
    wall: null,
  });

  it('reports the redirect home as a login wall instead of reading its featured jobs', async () => {
    extractPageContent.mockResolvedValue(listPage('https://www.workatastartup.com/'));
    const result = await scrapeSite(site());
    expect(result.authRequired).toBe(true);
    expect(result.submitted).toBe(0);
    expect(filterLinks).not.toHaveBeenCalled();
  });

  it('reads the directory while the login holds', async () => {
    extractPageContent.mockResolvedValue(listPage(DIRECTORY));
    const result = await scrapeSite(site());
    expect(result.authRequired).toBeFalsy();
    expect(filterLinks).toHaveBeenCalledWith([JOB]);
  });
});

describe('LinkedIn guest search when throttled', () => {
  const SEARCH =
    'https://www.linkedin.com/jobs/search?keywords=React&location=Remote&geoId=92000001&f_TPR=r86400&f_WT=2&position=1&pageNum=0';
  const site = () => makeSite({ url: SEARCH, name: 'www.linkedin.com' });
  const landing = (currentUrl: string, links: string[] = []) => ({
    text: 'Welcome to your professional community',
    html: '<html><body></body></html>',
    currentUrl,
    links,
    wall: null,
  });

  it('reports the bounce to the homepage as a wall, not as a listing with no links', async () => {
    extractPageContent.mockResolvedValue(landing('https://www.linkedin.com/'));
    const result = await scrapeSite(site());
    expect(result.authRequired).toBe(true);
    expect(result.linkStats).toBeUndefined();
  });

  it.each([
    'https://www.linkedin.com/authwall?trk=qf',
    'https://www.linkedin.com/login?session_redirect=x',
  ])('reports %s as a wall', async (currentUrl) => {
    extractPageContent.mockResolvedValue(landing(currentUrl));
    expect((await scrapeSite(site())).authRequired).toBe(true);
  });

  it('reads the search while LinkedIn serves it', async () => {
    const job = 'https://www.linkedin.com/jobs/view/4478195925/';
    extractPageContent.mockResolvedValue(landing(SEARCH, [job]));
    const result = await scrapeSite(site());
    expect(result.authRequired).toBeFalsy();
    expect(filterLinks).toHaveBeenCalledWith([job]);
  });
});

describe('a status-only site', () => {
  it('vouches for each unseen link instead of fetching it', async () => {
    const links = ['https://www.welcometothejungle.com/en/companies/acme/jobs/dev_1'];
    extractPageContent.mockResolvedValue({
      text: 'WTTJ',
      html: '<html><body>x</body></html>',
      currentUrl: 'https://www.welcometothejungle.com/en/jobs',
      links,
      wall: null,
    });
    const result = await scrapeSite(
      makeSite({ url: 'https://www.welcometothejungle.com/en/jobs', name: 'wttj' }),
    );
    expect(forEachPageParallel).not.toHaveBeenCalled();
    expect(result.submitted).toBe(1);
    expect(submitted()[0]).toMatchObject({
      url: links[0],
      site: 'wttj',
      skipClassification: true,
      title: 'New matches on Welcome to the Jungle',
    });
    // A status-only board never starts a zero-link streak.
    expect(result.linkStats).toBeUndefined();
  });
});

describe('factsFromPage', () => {
  const site = makeSite();
  const meta = (html: string) => ({
    title: 'Meta Title',
    date: 'meta date',
    resolvedUrl: JOB_URL,
    html,
  });

  it('carries what the handler parsed and flags what it could not', () => {
    const handler: SiteHandler = {
      name: 'test',
      parseWorkTypes: () => ['on-site'],
      parseLocation: () => 'Pune, India',
      shouldSkipDetail: () => '142 applicants',
      parseDetailPage: () => ({
        title: 'Parsed',
        company: 'Acme',
        date: '2026-09-01',
        description: BODY,
      }),
      workTypeSkipUnknown: true,
    };
    expect(factsFromPage(site, JOB_URL, BODY, meta('<html/>'), handler)).toEqual({
      url: JOB_URL,
      site: 'example',
      handler: 'test',
      text: BODY,
      workTypes: ['on-site'],
      workTypeSkipUnknown: true,
      location: 'Pune, India',
      skipReason: '142 applicants',
      title: 'Parsed',
      company: 'Acme',
      posted: '2026-09-01',
      description: BODY,
    });
  });

  it('leaves work type and location out when the handler cannot tell, keeping the skip-unknown trait', () => {
    const handler: SiteHandler = {
      name: 'test',
      parseWorkTypes: () => [],
      parseLocation: () => null,
      workTypeSkipUnknown: true,
    };
    expect(factsFromPage(site, JOB_URL, BODY, meta('<html/>'), handler)).toEqual({
      url: JOB_URL,
      site: 'example',
      handler: 'test',
      text: BODY,
      workTypeSkipUnknown: true,
      title: 'Meta Title',
      posted: 'meta date',
    });
  });

  it('records where a redirect landed', () => {
    const facts = factsFromPage(
      site,
      JOB_URL,
      BODY,
      { ...meta(''), resolvedUrl: 'https://example.com/jobs/final' },
      { name: 'test' },
    );
    expect(facts.resolvedUrl).toBe('https://example.com/jobs/final');
  });

  // A stalled tab reports these as location.href; the API contract takes
  // http(s) only, so passing one through 400s and loses the posting.
  it.each(['about:blank', 'chrome-error://chromewebdata/', ''])(
    'falls back to the listed URL when the tab reports %j',
    (resolvedUrl) => {
      const facts = factsFromPage(
        site,
        JOB_URL,
        BODY,
        { ...meta(''), resolvedUrl },
        { name: 'test' },
      );
      expect(facts.resolvedUrl).toBeUndefined();
      expect(facts.url).toBe(JOB_URL);
    },
  );

  it('parses nothing on a bot-blocked or empty page', () => {
    const handler: SiteHandler = {
      name: 'test',
      parseDetailPage: () => ({ title: 'Should not run' }),
    };
    expect(
      factsFromPage(site, JOB_URL, '', { ...meta('<html/>'), botWall: 'challenge' }, handler),
    ).toEqual({
      url: JOB_URL,
      site: 'example',
      text: '',
      botWall: 'challenge',
    });
    expect(factsFromPage(site, JOB_URL, '', meta('<html/>'), handler)).toEqual({
      url: JOB_URL,
      site: 'example',
      text: '',
    });
  });

  it('resolves the handler from the landed URL when nobody owns the content', () => {
    const html =
      '<html><head><title>Job Application for Senior Frontend Engineer at Acme</title></head>' +
      `<body><div class="job__description">${BODY}</div></body></html>`;
    const url = 'https://job-boards.greenhouse.io/acme/jobs/7925966';
    const facts = factsFromPage(site, url, BODY, { ...meta(html), resolvedUrl: url });
    expect(getHandler(url).parseDetailPage).toBeDefined();
    expect(facts.description).toContain('Merchant Portal MVP'.length > 0 ? 'React' : '');
    expect(facts.title).toBe('Senior Frontend Engineer');
    expect(facts.handler).toBe(getHandler(url).name);
  });
});

describe('a registered board’s pages feed handler health', () => {
  const POSTING = 'https://jobs.lever.co/hazel-marsh/0af577f3-813d-4763-9733-c6aaeb5211e7';
  const REDESIGNED = 'https://jobs.lever.co/hazel-marsh/5d1e0c2a-6b7f-4e1a-9c3d-2f8b7a6e5d4c';
  const REQUIRED = ['company', 'posted', 'description'];

  it('warns per page only for a field the board always shows, and hands each parse to the run', async () => {
    const events: Array<{ event: string; fields: Record<string, unknown> }> = [];
    fmt.setLogEvent((event, fields) => events.push({ event, fields }));
    extractPageContent.mockResolvedValue({
      text: 'Jobs',
      html: `<html><body><a href="${POSTING}">Job</a><a href="${REDESIGNED}">Job</a></body></html>`,
      currentUrl: 'https://example.com/jobs',
      links: [POSTING, REDESIGNED],
      wall: null,
    });
    servePages({
      [POSTING]: {
        text: BODY,
        html: fs.readFileSync(path.join(import.meta.dirname, 'fixtures/lever-detail.html'), 'utf8'),
      },
      // The markup moved on: no JSON-LD, none of the classes Lever's handler reads.
      [REDESIGNED]: {
        text: BODY,
        date: '2 days ago',
        html: '<html><body><main><h1>Lead Engineer</h1><p>Apply</p></main></body></html>',
      },
    });

    const result = await scrapeSite(makeSite());
    fmt.setLogEvent(() => {});

    expect(result.parses).toEqual([
      {
        handler: 'lever',
        listedBy: 'generic',
        found: ['company', 'posted', 'description', 'workType'],
        missed: ['location'],
        required: REQUIRED,
      },
      {
        handler: 'lever',
        listedBy: 'generic',
        found: ['company', 'posted'],
        missed: ['description', 'workType', 'location'],
        required: REQUIRED,
      },
    ]);
    // Location and work type went missing too, but Lever postings may name neither.
    expect(
      events.filter((e) => e.event === 'scraperWarnFieldNotParsed').map((e) => e.fields),
    ).toEqual([{ handler: 'lever', field: 'description', url: REDESIGNED }]);
  });
});

describe('handler registry', () => {
  it('routes linkedin jobs/collections to linkedinSearchHandler', () => {
    const handler = getHandler('https://www.linkedin.com/jobs/collections/remote-jobs');
    expect(handler).toBe(linkedinSearchHandler);
    expect(handler.listSource?.kind).toBe(LIST_SOURCE.interactive);
  });

  it('routes linkedin jobs/search-results to linkedinSearchHandler', () => {
    const handler = getHandler('https://www.linkedin.com/jobs/search-results/?keywords=react');
    expect(handler).toBe(linkedinSearchHandler);
  });
});

describe("a vendor posting's apply form reaches the API with its facts", () => {
  const GH_URL = 'https://job-boards.greenhouse.io/acme/jobs/123';
  const QUESTIONS_URL = 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?questions=true';
  const FORM = {
    questions: [
      { label: 'Email', required: true, fields: [{ name: 'email', type: 'input_text' }] },
      {
        label: 'Are you legally authorized to work in the U.S.?',
        required: true,
        fields: [{ name: 'question_1', type: 'multi_value_single_select', values: [] }],
      },
    ],
  };
  const vendorAsked: string[] = [];
  const vendor = (respond: () => Response) =>
    vi.stubGlobal('fetch', async (url: string) => {
      vendorAsked.push(String(url));
      return respond();
    });

  // The Google sweep is where most vendor postings come from: it streams one batch per board.
  const google = () =>
    makeSite({ url: 'https://www.google.com/search?q=postingwatch', name: 'www.google.com' });

  beforeEach(() => {
    vendorAsked.length = 0;
    extractPageContent.mockImplementation(async (_url, _selector, _waitMs, _handler, onLinks) => {
      onLinks?.([GH_URL]);
      return { text: 'results', html: '', currentUrl: google().url, links: [], wall: null };
    });
    servePages({
      [GH_URL]: { text: BODY, title: 'Senior React Developer', html: '<html></html>' },
    });
  });

  it('submits the posting with its questions, whichever board listed it', async () => {
    vendor(() => new Response(JSON.stringify(FORM), { status: 200 }));

    const result = await scrapeSite(google());

    expect(vendorAsked).toEqual([QUESTIONS_URL]);
    expect(result.submitted).toBe(1);
    expect(submitted()[0]).toMatchObject({
      url: GH_URL,
      text: BODY,
      applyQuestions: [
        { label: 'Are you legally authorized to work in the U.S.?', isRequired: true },
      ],
    });
  });

  it('still submits the posting when the vendor fails, with no questions', async () => {
    vendor(() => new Response('upstream error', { status: 502 }));

    const result = await scrapeSite(google());

    expect(result.submitted).toBe(1);
    expect(submitted()[0]).toMatchObject({ url: GH_URL, text: BODY });
    expect(submitted()[0]).not.toHaveProperty('applyQuestions');
  });

  it('asks no vendor for a page that was a bot wall', async () => {
    vendor(() => new Response(JSON.stringify(FORM), { status: 200 }));
    forEachPageParallel.mockImplementation(async (urls, _options, callback) => {
      for (const url of urls) {
        await callback(url, 'Verify you are human', {
          title: '',
          date: '',
          resolvedUrl: url,
          html: '',
          botWall: 'challenge',
        });
      }
    });

    await scrapeSite(google());

    expect(vendorAsked).toEqual([]);
    expect(submitted()[0]).toMatchObject({ url: GH_URL, botWall: 'challenge' });
  });
});

describe('a listed apply form is read as the posting it belongs to', () => {
  // Lever's shape: the form is the posting's path plus a step.
  const listing = (hrefs: string[]) => ({
    text: 'React jobs',
    html: `<html><body>${hrefs.map((h) => `<a href="${h}">Job</a>`).join('')}</body></html>`,
    currentUrl: 'https://example.com/jobs',
    links: hrefs,
    wall: null,
  });

  it('claims, fetches and submits the posting, never the form', async () => {
    extractPageContent.mockResolvedValue(listing([`${JOB_URL}/apply`]));

    const result = await scrapeSite(makeSite());

    expect(filterLinks).toHaveBeenCalledWith([JOB_URL]);
    expect(fetchedBatches()).toEqual([[JOB_URL]]);
    expect(result.submitted).toBe(1);
    expect(submitted()[0]).toMatchObject({ url: JOB_URL, text: BODY });
  });

  it('lists a posting shown beside its own apply forms once', async () => {
    extractPageContent.mockResolvedValue(
      listing([`${JOB_URL}/apply/applyManually`, JOB_URL, `${JOB_URL}/apply`]),
    );

    const result = await scrapeSite(makeSite());

    expect(filterLinks).toHaveBeenCalledWith([JOB_URL]);
    expect(fetchedBatches()).toEqual([[JOB_URL]]);
    expect(result.linkStats).toEqual({ links: 3, jobLinks: 1 });
  });

  it('collapses a form and its posting that a search streams in separate batches', async () => {
    const site = makeSite({
      url: 'https://www.google.com/search?q=postingwatch',
      name: 'www.google.com',
    });
    // The shape of the Google sweep: one batch per board, pushed while it runs.
    extractPageContent.mockImplementation(async (_url, _selector, _waitMs, _handler, onLinks) => {
      onLinks?.([`${JOB_URL}/apply`]);
      onLinks?.([JOB_URL]);
      return { text: 'results', html: '', currentUrl: site.url, links: [], wall: null };
    });

    const result = await scrapeSite(site);

    expect(filterLinks.mock.calls.flat(2)).toEqual([JOB_URL]);
    expect(fetchedBatches()).toEqual([[JOB_URL]]);
    expect(result.submitted).toBe(1);
    expect(submitted()[0]).toMatchObject({ url: JOB_URL, text: BODY });
  });
});

describe('LinkedIn postings another board lists', () => {
  // LinkedIn walls a kept guest session after ~10 pages and parallel tabs within seconds
  // (measured 2026-10-14); a feed listing its postings read them with neither guard.
  it('are read one tab at a time on a wiped session, whatever board found them', async () => {
    const linkedinJob = 'https://www.linkedin.com/jobs/view/4478404868/';
    const feed = JSON.stringify([{ link: linkedinJob }, { link: JOB_URL }]);
    extractPageContent.mockResolvedValue({
      text: feed,
      html: `<html><body><pre>${feed}</pre></body></html>`,
      currentUrl: 'https://www.remotefrontendjobs.com/api/jobs',
      links: [],
      wall: null,
    });

    await scrapeSite(
      makeSite({ url: 'https://www.remotefrontendjobs.com/', name: 'www.remotefrontendjobs.com' }),
    );

    const optionsFor = (url: string) =>
      forEachPageParallel.mock.calls.find(([urls]) => urls.includes(url))?.[1];
    // The precondition: the other board's postings are read with more than one tab.
    expect(config.fetchWorkers).toBeGreaterThan(1);
    expect(optionsFor(JOB_URL)?.workers).toBe(config.fetchWorkers);
    expect(optionsFor(JOB_URL)?.profile.clearSessionBeforeFetch).toBeFalsy();
    expect(optionsFor(linkedinJob)?.workers).toBe(1);
    expect(optionsFor(linkedinJob)?.profile.clearSessionBeforeFetch).toBe(true);
  });
});

describe('an iCIMS job link is read as the document inside its iframe', () => {
  // The branded page at /jobs/<id>/<slug>/job holds the posting in an iframe; a tab on it
  // reads only the chrome (188 of 188 pages over 14 days, 2026-10-24).
  const SHELL = 'https://careers-acme.icims.com/jobs/8996/enablement-manager/job';
  const DOCUMENT = 'https://careers-acme.icims.com/jobs/8996/job?in_iframe=1';

  it('claims, fetches and submits the ?in_iframe=1 document, once for every spelling of the link', async () => {
    const hrefs = [SHELL, `${SHELL}?mobile=false&width=753&needsRedirect=false`];
    extractPageContent.mockResolvedValue({
      text: 'Frontend jobs',
      html: `<html><body>${hrefs.map((h) => `<a href="${h}">Job</a>`).join('')}</body></html>`,
      currentUrl: 'https://example.com/jobs',
      links: hrefs,
      wall: null,
    });
    servePages({ [DOCUMENT]: { text: BODY, title: 'Enablement Manager' } });

    await scrapeSite(makeSite());

    expect(filterLinks).toHaveBeenCalledWith([DOCUMENT]);
    expect(fetchedBatches()).toEqual([[DOCUMENT]]);
    expect(submitted()[0]).toMatchObject({ url: DOCUMENT });
  });
});

describe('a Workable agent feed link is read as the posting a person opens', () => {
  // reactjobs.io's shapes since 2026-10: Workable's Markdown feeds, which serve
  // plain text with or without the .md, never the posting page.
  const UUID = '0d8522ee-b932-4a85-9b2d-6b8ddc88c423';
  const BOARD_POSTING = `https://jobs.workable.com/view/${UUID}`;
  const CAREERS_POSTING = 'https://apply.workable.com/seeq/j/057E2012B1/';

  it.each([
    [
      BOARD_POSTING,
      [
        `https://jobs.workable.com/jobs/${UUID}.md?ref=reactjobs.io`,
        `https://jobs.workable.com/jobs/${UUID}`,
      ],
    ],
    [
      CAREERS_POSTING,
      [
        'https://apply.workable.com/seeq/jobs/view/057E2012B1.md?ref=reactjobs.io',
        'https://apply.workable.com/seeq/jobs/view/057E2012B1',
      ],
    ],
  ])('claims, fetches and submits %s once beside its feed spellings', async (POSTING, feeds) => {
    const hrefs = [...feeds, POSTING];
    extractPageContent.mockResolvedValue({
      text: 'React jobs',
      html: `<html><body>${hrefs.map((h) => `<a href="${h}">Job</a>`).join('')}</body></html>`,
      currentUrl: 'https://reactjobs.io/?isRemote=true',
      links: hrefs,
      wall: null,
    });

    const result = await scrapeSite(
      makeSite({ url: 'https://reactjobs.io/?isRemote=true', name: 'reactjobs.io' }),
    );

    expect(filterLinks).toHaveBeenCalledWith([POSTING]);
    expect(fetchedBatches()).toEqual([[POSTING]]);
    expect(submitted()[0]).toMatchObject({ url: POSTING });
    expect(result.linkStats).toEqual({ links: 3, jobLinks: 1 });
  });
});

describe('runAllSites with no browser to run', () => {
  // Container mode with Docker stopped: the fix is in the resolver's own message, so the run must pass it on.
  const reason =
    'Docker is needed for BROWSER_CONTAINER, and it is missing or its daemon is unreachable';

  it("fails with the resolver's reason and visits no site", async () => {
    vi.mocked(browserMod.resolveCdpEndpoint).mockRejectedValue(new Error(reason));

    await expect(runAllSites([makeSite({ url: 'https://example.com/jobs' })])).rejects.toThrow(
      reason,
    );
    expect(extractPageContent).not.toHaveBeenCalled();
  });
});
