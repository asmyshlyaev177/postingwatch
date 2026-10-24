import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { jobindexHandler, readSearchLinks } from '#src/handlers/jobindex.js';
import { DETAIL_SOURCE, LIST_SOURCE } from '#src/handlers/types.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so names are mocks. The list is the served search page, whose 14
// cards live in its `Stash` script; the postings are what fetchPageHttp hands the parsers: a
// Jobindex-written one with the facts sidebar, and a crawled one with no company profile.
const SEARCH = 'https://www.jobindex.dk/jobsoegning?q=frontend&jobage=3&sort=date';
const POSTING = 'https://www.jobindex.dk/jobannonce/q3141592';

// The served page's script with a card per href, the way the board ships its results.
const searchPage = (hrefs: string[]) => {
  const results = hrefs.map((href, i) => ({
    tid: `h${i}`,
    html: `<div class="jobsearch-result"><h4><a data-click="/c?t=h${i}" href="${href}">x</a></h4></div>`,
  }));
  const stash = { 'jobsearch/result_app': { storeData: { searchResponse: { results } } } };
  return `<script>//<![CDATA[\n    var Stash = ${JSON.stringify(stash)};\n//]]></script>`;
};

// A posting's sidebar card, in the posting's own language.
const factsCard = (label: string, value: string) =>
  `<div class="jobtext-sidebar-card"><dl><dt class="jobtext-sidebar-card__dt">${label}</dt>` +
  `<dd class="jobtext-sidebar-card__dd">${value}</dd></dl></div>`;

describe('the jobindex.dk registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(jobindexHandler);
    expect(getHandler(POSTING)).toBe(jobindexHandler);
    expect(getHandler('https://jobindex.dk/jobannonce/r14058032/senior-ai-engineer')).toBe(
      jobindexHandler,
    );
  });

  it('leaves other sites naming it, and the sister board, to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.jobindex.dk/jobannonce/h1',
      'https://www.it-jobbank.dk/jobannonce/z4248608/x',
      'https://notjobindex.dk/jobannonce/h1',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });

  it('reads its list in Node and its postings over plain HTTPS, each link by its own host', () => {
    expect(jobindexHandler.listSource?.kind).toBe(LIST_SOURCE.feed);
    expect(jobindexHandler.detailSource?.kind).toBe(DETAIL_SOURCE.http);
    expect(jobindexHandler.perDomainDetailFetch).toBe(true);
  });
});

describe('readSearchLinks', () => {
  it("reads the page's 14 cards in listing order", () => {
    const links = readSearchLinks(fixture('jobindex-list.html'));
    expect(links).toHaveLength(14);
    expect(links[0]).toMatch(
      /^https:\/\/[a-z-]+\.[a-z-]+\.com\/jobs\/\d+-frontend-software-developer/,
    );
    expect(links.at(-1)).toBe('https://www.jobindex.dk/jobannonce/k97506302');
  });

  it('cuts a Jobindex posting to its id, which serves it under any slug', () => {
    const links = readSearchLinks(fixture('jobindex-list.html'));
    const hosted = links.filter((link) => link.startsWith('https://www.jobindex.dk/'));
    expect(hosted).toEqual([
      'https://www.jobindex.dk/jobannonce/v5251346',
      'https://www.jobindex.dk/jobannonce/k24182225',
      'https://www.jobindex.dk/jobannonce/k97506302',
    ]);
  });

  it("keeps an employer's own page as the card links it, query and all", () => {
    const links = readSearchLinks(fixture('jobindex-list.html'));
    expect(links).toContain(
      'https://candidate.hr-manager.net/ApplicationInit.aspx?cid=24329042&ProjectId=10000604&DepartmentId=15671554&MediaId=5130',
    );
  });

  it('keeps a redirect wrapper for the feed to resolve', () => {
    const links = readSearchLinks(fixture('jobindex-list.html'));
    expect(links.filter((link) => new URL(link).pathname === '/c')).toEqual([
      'https://www.it-jobbank.dk/c?t=z4248608&ctx=j&utm_source=partner&utm_medium=jobindex&utm_campaign=jobannonce',
    ]);
  });

  it('lists a posting once and skips cards without a link', () => {
    const html = searchPage([
      'https://www.jobindex.dk/jobannonce/h1/frontend',
      'https://www.jobindex.dk/jobannonce/h1/frontend-developer',
      '#',
      '/bruger/dine-job/h1/gem',
    ]);
    expect(readSearchLinks(html)).toEqual(['https://www.jobindex.dk/jobannonce/h1']);
  });

  it('throws on a page without the results script, which is drift and not an empty search', () => {
    expect(() => readSearchLinks('<html><body>Ledige job</body></html>')).toThrow();
    expect(readSearchLinks(searchPage([]))).toEqual([]);
  });
});

describe('jobindexHandler feed', () => {
  afterEach(() => vi.unstubAllGlobals());

  const fetchLinks = (url: string) => {
    const source = jobindexHandler.listSource;
    if (source?.kind !== LIST_SOURCE.feed) throw new Error('not a feed');
    return source.fetchLinks(url);
  };

  // The search answers the page; each wrapper answers its 302, or `null` for a failed request.
  const stubBoard = (page: string, redirects: Record<string, string | null>) => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(url);
      if (url === SEARCH) return new Response(page, { status: 200 });
      expect(init?.redirect).toBe('manual');
      const location = redirects[url];
      if (location === null || location === undefined) throw new Error('offline');
      return new Response(null, { status: 302, headers: { location } });
    });
    return asked;
  };

  it('reads the job-site line and resolves each wrapper to the posting it names', async () => {
    const wrapper = 'https://www.it-jobbank.dk/c?t=h9&ctx=j';
    const asked = stubBoard(
      searchPage([
        'https://www.jobindex.dk/jobannonce/h1/x',
        wrapper,
        'https://jobs.example.com/7',
      ]),
      { [wrapper]: 'https://www.it-jobbank.dk/jobannonce/h9/full-stack-developer' },
    );
    expect(await fetchLinks(SEARCH)).toEqual([
      'https://www.jobindex.dk/jobannonce/h1',
      'https://www.it-jobbank.dk/jobannonce/h9/full-stack-developer',
      'https://jobs.example.com/7',
    ]);
    expect(asked).toEqual([SEARCH, wrapper]);
  });

  it('cuts a wrapper that lands on a Jobindex posting, and reads a relative Location', async () => {
    const wrapper = 'https://www.jobindex.dk/c?t=h2&ctx=w';
    stubBoard(searchPage([wrapper]), { [wrapper]: '/jobannonce/h2/frontend-developer' });
    expect(await fetchLinks(SEARCH)).toEqual(['https://www.jobindex.dk/jobannonce/h2']);
  });

  it('drops a wrapper that does not resolve and keeps the rest', async () => {
    const wrapper = 'https://www.jobindex.dk/c?t=h3&ctx=w';
    stubBoard(searchPage([wrapper, 'https://www.jobindex.dk/jobannonce/h4']), { [wrapper]: null });
    expect(await fetchLinks(SEARCH)).toEqual(['https://www.jobindex.dk/jobannonce/h4']);
  });

  it('fails the site when the search does not answer 200', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 503 }));
    await expect(fetchLinks(SEARCH)).rejects.toThrow(/503/);
  });
});

describe('jobindexHandler.parseDetailPage', () => {
  const parse = (html: string) => jobindexHandler.parseDetailPage!(html, POSTING);

  it('reads a Jobindex-written posting, header stripped by the HTTP fetch', () => {
    const facts = parse(fixture('jobindex-detail.html'));
    expect(facts.title).toBe(
      'Intern NAV/BC-udvikler – få indflydelse på ERP-platformen tæt på forretningen',
    );
    expect(facts.company).toBe('Willow Anchor');
    expect(facts.date).toBe('2026-10-20');
    const text = markdownToText(facts.description ?? '');
    expect(text).toMatch(/^Har du lyst til at komme tættere på brugerne/);
    expect(text).toContain('Dynamics NAV og Business Central');
    // The sidebar's dates and facts are not the posting's text.
    expect(text).not.toContain('Ansøgningsfrist');
    expect(facts.description).toMatch(/^- /m);
  });

  it('reads a crawled posting, which has no company profile and lists recommended jobs', () => {
    const facts = parse(fixture('jobindex-detail-crawled.html'));
    expect(facts.title).toBe('Senior AI Engineer (Full-Stack)');
    expect(facts.company).toBeUndefined();
    expect(facts.date).toBe('2026-10-20');
    expect(markdownToText(facts.description ?? '')).toContain('Strong full-stack TypeScript');
  });

  it("reads an employer's branded page by its og:title and main block", () => {
    const body = 'Vi søger to udviklere til vores team i København. '.repeat(4);
    const html =
      '<title>To udviklere</title><meta content="To udviklere" property="og:title">' +
      `<body><main><section><p>${body}</p></section></main></body>`;
    expect(parse(html)).toMatchObject({
      title: 'To udviklere',
      company: undefined,
      date: undefined,
    });
    expect(parse(html).description).toContain('Vi søger to udviklere');
  });
});

describe('jobindexHandler.parseLocation', () => {
  it("is the map link's address", () => {
    expect(jobindexHandler.parseLocation!(fixture('jobindex-detail.html'))).toBe(
      'Judy 4, 5250 Odense SV',
    );
    expect(jobindexHandler.parseLocation!(fixture('jobindex-detail-crawled.html'))).toBe(
      'Copenhagen',
    );
  });

  it('is unknown on a page without the map', () => {
    expect(jobindexHandler.parseLocation!('<main><p>København</p></main>')).toBeNull();
  });
});

describe('jobindexHandler.parseWorkTypes', () => {
  const parse = (html: string) => jobindexHandler.parseWorkTypes!(html, POSTING);

  it('reads the remote-work row of the saved posting', () => {
    expect(parse(fixture('jobindex-detail.html'))).toEqual(['on-site']);
  });

  it.each([
    ['Hjemmearbejde:', '100 % hjemmearbejde', ['remote']],
    ['Remote work:', '100% remote', ['remote']],
    ['Hjemmearbejde:', 'Muligt', ['hybrid']],
    ['Remote work:', 'Possible', ['hybrid']],
    ['Hjemmearbejde:', 'Tilbydes ikke', ['on-site']],
    ['Remote work:', 'Not offered', ['on-site']],
    ['Remote work:', 'Not disclosed', []],
  ])('reads "%s %s"', (label, value, expected) => {
    expect(parse(factsCard(label, value))).toEqual(expected);
  });

  it("reads the row on an employer's branded page, which prints both labels", () => {
    const html =
      '<p class="m-0"><strong class="in-danish">Hjemmearbejde:</strong>' +
      '<strong class="in-english">Remote work:</strong> Muligt</p>';
    expect(parse(html)).toEqual(['hybrid']);
  });

  it('is unknown on a crawled posting, which has no row', () => {
    expect(parse(fixture('jobindex-detail-crawled.html'))).toEqual([]);
  });

  it('reads nothing from the description', () => {
    expect(parse('<section class="jobtext-jobad__body"><p>100% remote</p></section>')).toEqual([]);
  });
});

describe('jobindexHandler.shouldSkipDetail', () => {
  it('skips an expired posting, which redirects to the archive', () => {
    const archive =
      '<main id="main-content"><div class="archive-container"><div class="archive-header">' +
      '<p>Dette er en gammel version af jobannoncen</p></div>' +
      '<iframe class="archive-content" src="/arkiv/indhold/h1"></iframe></div></main>';
    expect(jobindexHandler.shouldSkipDetail!(archive)).toBe('closed');
  });

  it('keeps a live posting', () => {
    expect(jobindexHandler.shouldSkipDetail!(fixture('jobindex-detail.html'))).toBeNull();
  });
});
