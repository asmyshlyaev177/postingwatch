import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  boardFromUrl,
  normalizeWorkType,
  parseWorkableSearchJob,
  providerByName,
  PROVIDERS,
} from '#src/ats/providers.js';
import { applyPollResult, boardKey, selectDueBoards, type PollOutcome } from '#src/ats/registry.js';
import type { AtsBoard } from '@postingwatch/api/contract';
import { atsHandler, __testing } from '#src/handlers/ats.js';
import { DETAIL_SOURCE, LIST_SOURCE, type DetailSource } from '#src/handlers/types.js';
import { runPool } from '#src/pool.js';
import { config } from '@postingwatch/core/config';
import * as fmt from '@postingwatch/core/log-formats';
import type { WorkType } from '@postingwatch/core/types';
import * as api from '#src/client.js';

// The board sweep talks to the API for its registry; these tests stand in for it.
vi.mock('#src/client.js', () => ({
  knownUrls: vi.fn(async () => []),
  registerBoards: vi.fn(async () => ({})),
  listBoards: vi.fn(async () => []),
  recordPolls: vi.fn(async () => {}),
}));

const parse = (provider: string, payload: unknown, token: string) =>
  providerByName(provider)!.parse(payload, token);

/** A job URL of each provider's, with the provider and board token it names. */
const BOARD_URLS: Array<[url: string, provider: string, token: string]> = [
  ['https://job-boards.greenhouse.io/descript/jobs/7986059003', 'greenhouse', 'descript'],
  ['https://boards.greenhouse.io/okta/jobs/8079108', 'greenhouse', 'okta'],
  ['https://job-boards.eu.greenhouse.io/moniepoint/jobs/4972341101', 'greenhouse', 'moniepoint'],
  ['https://boards.eu.greenhouse.io/nix/jobs/4402', 'greenhouse', 'nix'],
  ['https://jobs.lever.co/lendbuzz/f3c0d168-fc27-4a3e-89f4-b3efcf1db4b4', 'lever', 'lendbuzz'],
  ['https://jobs.eu.lever.co/olx/5827a97c-156c-4af5-ade6-0a22c45c72da', 'lever-eu', 'olx'],
  ['https://jobs.ashbyhq.com/g2i/b2f1846c-ae29-4f24-b2b6-33b6b71eb7a4', 'ashby', 'g2i'],
  ['https://jobs.smartrecruiters.com/Versant3/744000147018709', 'smartrecruiters', 'Versant3'],
  ['https://apply.workable.com/vecten/j/869397D5EE/', 'workable', 'vecten'],
  ['https://codepepper.recruitee.com/o/project-manager-2', 'recruitee', 'codepepper'],
  ['https://jobs.dayforcehcm.com/en-US/gannett/CANDIDATEPORTAL/jobs/91629', 'dayforce', 'gannett'],
  ['https://census.breezy.hr/p/05c93e26908b01-application-security-lead', 'breezy', 'census'],
  ['https://lunar.teamtailor.com/jobs/8378099-senior-finance-engineer', 'teamtailor', 'lunar'],
  ['https://jobs.gem.com/gem/4965519002', 'gem', 'gem'],
  [
    'https://workwithus.pinpointhq.com/en/postings/ce6c9e5c-a2d3-42b0-a01e-9edeae315b04',
    'pinpoint',
    'workwithus',
  ],
  ['https://personio.jobs.personio.de/job/1834171', 'personio', 'personio'],
  ['https://acme.jobs.personio.com/job/2210945', 'personio', 'acme'],
];

describe('boardFromUrl', () => {
  it.each(BOARD_URLS)('reads the board out of %s', (url, provider, token) => {
    expect(boardFromUrl(url)).toEqual({ provider, token });
  });

  it.each([
    // No account in the path — these discover nothing rather than a bogus board.
    'https://jobs.workable.com/view/idacSir68iqDATNg96ZPkf/remote-software-engineer',
    'https://jobs.lever.co/acme',
    'https://www.linkedin.com/jobs/view/4466027647',
    'https://jobs.eu.lever.co/olx',
  ])('yields no board for %s', (url) => {
    expect(boardFromUrl(url)).toBeNull();
  });
});

// A vendor's boards are discovered only through a Google `site:` query, so a reader without one finds no board.
const NOT_SEARCHED_ON_GOOGLE: Record<string, string> = {
  workable: 'its global search reads it whole, and jobs.workable.com/view names no account',
};

describe("each vendor's Google site", () => {
  // `site:a.b` returns every host under a.b as well.
  const isUnder = (host: string, site: string) => host === site || host.endsWith(`.${site}`);

  it('is declared by every provider but the exempt ones', () => {
    const undeclared = PROVIDERS.filter((p) => (p.searchSites ?? []).length === 0);
    expect(undeclared.map((p) => p.name)).toEqual(Object.keys(NOT_SEARCHED_ON_GOOGLE));
  });

  it.each(BOARD_URLS.filter(([, provider]) => !(provider in NOT_SEARCHED_ON_GOOGLE)))(
    'holds %s',
    (url, provider) => {
      const host = new URL(url).hostname;
      const sites = providerByName(provider)?.searchSites ?? [];
      expect(sites.some((site) => isUnder(host, site))).toBe(true);
    },
  );
});

// Probed 2026-10-23: boards-api.greenhouse.io lists EU boards (moniepoint, 141 jobs), while
// api.lever.co answers 404 for EU accounts (olx, creatio, pnlfin) and api.eu.lever.co lists them.
describe('EU boards', () => {
  it('lists an EU Greenhouse board on the shared boards-api', () => {
    const board = boardFromUrl('https://job-boards.eu.greenhouse.io/moniepoint/jobs/4972341101')!;
    expect(providerByName(board.provider)!.listUrl(board.token)).toBe(
      'https://boards-api.greenhouse.io/v1/boards/moniepoint/jobs',
    );
  });

  it('lists an EU Lever board on the EU API and keeps its postings on the EU host', () => {
    const board = boardFromUrl(
      'https://jobs.eu.lever.co/olx/5827a97c-156c-4af5-ade6-0a22c45c72da',
    )!;
    const provider = providerByName(board.provider)!;
    expect(provider.listUrl(board.token)).toBe('https://api.eu.lever.co/v0/postings/olx?mode=json');
    const hostedUrl = 'https://jobs.eu.lever.co/olx/ff926e8f-098c-4cf8-80dd-4df08e053bd0';
    expect(provider.parse([{ text: 'Frontend Engineer', hostedUrl }], 'olx')).toMatchObject([
      { url: hostedUrl, title: 'Frontend Engineer', company: 'Olx' },
    ]);
  });
});

describe('provider payload parsing', () => {
  it('builds the canonical board URL for greenhouse, not the employer mirror', () => {
    const [job] = parse(
      'greenhouse',
      {
        jobs: [
          {
            id: 8079108,
            title: 'Frontend Engineer',
            company_name: 'Okta',
            absolute_url: 'https://www.okta.com/company/careers/opportunity/8079108?gh_jid=8079108',
            first_published: '2026-07-24T10:08:28-04:00',
            location: { name: 'Madrid, Spain' },
            content: '&lt;p&gt;Build the &amp;quot;web&amp;quot; app&lt;/p&gt;',
          },
        ],
      },
      'okta',
    );
    expect(job.url).toBe('https://job-boards.greenhouse.io/okta/jobs/8079108');
    expect(job.company).toBe('Okta');
    expect(job.postedAt).toBe(Date.parse('2026-07-24T10:08:28-04:00'));
    // Greenhouse double-escapes the body; a still-encoded blob reaches the LLM
    // as literal &lt;p&gt; noise.
    expect(job.descriptionHtml).toBe('<p>Build the &quot;web&quot; app</p>');
  });

  // No work-type field: the place's own words, as the board page's handler reads them.
  it.each([
    ['Hybrid - Berlin', 'hybrid'],
    ['Remote - US', 'remote'],
    ['Madrid, Spain', null],
  ])('reads the greenhouse work type from the place %j', (name, workType) => {
    const [job] = parse(
      'greenhouse',
      { jobs: [{ id: 1, title: 'Engineer', location: { name } }] },
      'acme',
    );
    expect(job.workType).toBe(workType);
  });

  it('names the company from the board token when the payload omits it', () => {
    const [job] = parse(
      'lever',
      [
        {
          text: 'Senior Frontend Engineer',
          hostedUrl: 'https://jobs.lever.co/acme-labs/abc',
          createdAt: 1785916820702,
          workplaceType: 'remote',
          categories: { location: 'Paris' },
          description: '<p>body</p>',
          additional: '<p>more</p>',
        },
      ],
      'acme-labs',
    );
    expect(job).toMatchObject({
      company: 'Acme Labs',
      workType: 'remote',
      location: 'Paris',
      descriptionHtml: '<p>body</p><p>more</p>',
    });
  });

  it('reads a whole dayforce posting out of the feed', () => {
    const [job] = parse(
      'dayforce',
      [
        {
          Title: 'Executive Editor',
          Description: '<p>body</p>',
          CompanyName: 'Gannett',
          JobDetailsUrl: 'https://jobs.dayforcehcm.com/en-US/gannett/CANDIDATEPORTAL/jobs/91629',
          City: 'McLean',
          State: 'Virginia',
          Country: 'USA',
          DatePosted: '2026-09-02T03:00:00',
          IsVirtualLocation: true,
        },
      ],
      'gannett',
    );
    expect(job).toMatchObject({
      company: 'Gannett',
      location: 'McLean, Virginia, USA',
      workType: 'remote',
      descriptionHtml: '<p>body</p>',
    });
    expect(job.postedAt).toBe(Date.parse('2026-09-02T03:00:00'));
  });

  it("takes the breezy work type from the location's remote_details, not is_remote", () => {
    const position = (name: string, remote_details: { value: string; label: string }) => ({
      name,
      url: `https://census.breezy.hr/p/05c93e26908b01-${name.toLowerCase().replace(/ /g, '-')}`,
      published_date: '2026-07-30T12:40:43.951Z',
      location: { name: 'Worldwide', is_remote: true, remote_details },
      description: '<p>body</p>',
    });
    const [remote, hybrid] = parse(
      'breezy',
      [
        position('Application Security Lead', {
          value: 'remote',
          label: 'Fully remote, no location restrictions',
        }),
        position('Platform Lead', {
          value: 'hybrid',
          label: 'Hybrid (Some remote, some in person)',
        }),
      ],
      'census',
    );
    expect(remote).toMatchObject({ company: 'Census', location: 'Worldwide', workType: 'remote' });
    expect(hybrid.workType).toBe('hybrid');
  });

  it('reads the teamtailor place out of the embedded JobPosting', () => {
    const [job] = parse(
      'teamtailor',
      {
        items: [
          {
            title: 'Senior Finance Engineer',
            url: 'https://lunar.teamtailor.com/jobs/8378099-senior-finance-engineer',
            date_published: '2026-09-15T06:55:11+02:00',
            content_html: '<p>body</p>',
            _jobposting: {
              hiringOrganization: { name: 'Lunar' },
              jobLocation: [{ address: { addressLocality: 'København', addressCountry: 'DK' } }],
            },
          },
        ],
      },
      'lunar',
    );
    expect(job).toMatchObject({ company: 'Lunar', location: 'København, DK' });
    expect(job.postedAt).toBe(Date.parse('2026-09-15T06:55:11+02:00'));
  });

  it('keeps the gem body raw, unlike the greenhouse shape it copies', () => {
    const [job] = parse(
      'gem',
      [
        {
          title: 'Frontend Engineer',
          absolute_url: 'https://jobs.gem.com/gem/4965519002',
          first_published_at: '2020-11-17T15:37:23.000Z',
          location: { name: 'San Francisco, United States' },
          location_type: 'hybrid',
          content: '<h2>Role Details</h2>',
        },
      ],
      'gem',
    );
    expect(job).toMatchObject({
      location: 'San Francisco, United States',
      workType: 'hybrid',
      descriptionHtml: '<h2>Role Details</h2>',
    });
  });

  it('leaves a pinpoint posting undated rather than using the deadline', () => {
    const [job] = parse(
      'pinpoint',
      {
        data: [
          {
            title: 'Senior Product Engineer',
            url: 'https://workwithus.pinpointhq.com/en/postings/ce6c9e5c',
            deadline_at: '2026-12-01T00:00:00Z',
            workplace_type: 'remote',
            location: { city: 'London', province: 'London', name: 'Remote' },
            description: '<p>body</p>',
            key_responsibilities: '<p>duties</p>',
          },
        ],
      },
      'workwithus',
    );
    // A deadline is not a publication date, and PostingWatch keeps undated postings.
    expect(job.postedAt).toBe(0);
    expect(job).toMatchObject({
      location: 'London, London',
      workType: 'remote',
      descriptionHtml: '<p>body</p><p>duties</p>',
    });
  });

  it('builds the personio job URL and ignores the nested additional office', () => {
    const [job] = parse(
      'personio',
      `<?xml version="1.0" encoding="UTF-8"?>
       <workzag-jobs>
         <position>
           <id>1834171</id>
           <subcompany>Personio SE &amp; Co. KG</subcompany>
           <office>Munich</office>
           <additionalOffices><office>Berlin</office></additionalOffices>
           <name>Staff Software Engineer</name>
           <jobDescriptions>
             <jobDescription>
               <name>Your mission</name>
               <value><![CDATA[<p>Build the platform</p>]]></value>
             </jobDescription>
           </jobDescriptions>
           <createdAt>2024-11-13T14:10:41+00:00</createdAt>
         </position>
       </workzag-jobs>`,
      'personio',
    );
    expect(job).toMatchObject({
      url: 'https://personio.jobs.personio.de/job/1834171',
      title: 'Staff Software Engineer',
      company: 'Personio SE & Co. KG',
      // Munich is the posting's office; Berlin is nested a level down.
      location: 'Munich',
      // The section heading must stay separated from the body it labels.
      descriptionHtml: '<h3>Your mission</h3><p>Build the platform</p>',
    });
  });

  it('leaves the ashby work type unknown without workplaceType, isRemote notwithstanding', () => {
    const [job] = parse(
      'ashby',
      {
        jobs: [
          {
            title: 'Frontend Engineer',
            jobUrl: 'https://jobs.ashbyhq.com/ramp/1',
            isRemote: true,
            location: 'New York',
            secondaryLocations: [{ location: 'Berlin' }],
            publishedAt: '2026-04-07T17:12:35.753+00:00',
            descriptionHtml: '<p>body</p>',
          },
        ],
      },
      'ramp',
    );
    expect(job.workType).toBeNull();
    expect(job.location).toBe('New York, Berlin');
  });

  it('reads smartrecruiters arrangement flags and leaves the body for hydrate', () => {
    const [job] = parse(
      'smartrecruiters',
      {
        content: [
          {
            id: '744000148964436',
            name: 'Frontend Engineer',
            company: { name: 'ABOUT YOU SE & Co. KG' },
            releasedDate: '2026-09-11T09:03:01.346Z',
            location: { city: 'Hamburg', region: 'HH', country: 'de', remote: false, hybrid: true },
          },
        ],
      },
      'aboutyougmbh',
    );
    expect(job).toMatchObject({
      url: 'https://jobs.smartrecruiters.com/aboutyougmbh/744000148964436',
      company: 'ABOUT YOU SE & Co. KG',
      location: 'Hamburg, HH, DE',
      workType: 'hybrid',
      descriptionHtml: '',
    });
  });

  // Its pages say on_site wherever both flags are false (29 of 29 sampled, 2026-10-03).
  it('reads smartrecruiters postings with neither flag as on-site, but not ones without flags', () => {
    const job = (location: Record<string, unknown>) =>
      parse('smartrecruiters', { content: [{ id: '1', name: 'Engineer', location }] }, 'afry')[0];
    expect(job({ city: 'Örebro', country: 'se', remote: false, hybrid: false }).workType).toBe(
      'on-site',
    );
    expect(job({ city: 'Örebro', country: 'se' }).workType).toBeNull();
  });

  it('takes the workable company from the account, not the token', () => {
    const [job] = parse(
      'workable',
      {
        name: 'Vecten',
        jobs: [
          {
            title: 'Full-Stack Engineer',
            shortlink: 'https://apply.workable.com/j/869397D5EE',
            telecommuting: true,
            published_on: '2026-04-15',
            city: 'Warsaw',
            country: 'Poland',
            description: '<p>body</p>',
          },
        ],
      },
      'vecten',
    );
    expect(job).toMatchObject({
      company: 'Vecten',
      workType: 'remote',
      location: 'Warsaw, Poland',
    });
  });

  it('rebuilds the recruitee board URL rather than the custom careers domain', () => {
    const [job] = parse(
      'recruitee',
      {
        offers: [
          {
            slug: 'frontend-engineer',
            title: 'Frontend Engineer',
            careers_url: 'https://careers.hostaway.com/o/frontend-engineer',
            company_name: 'Hostaway',
            remote: true,
            published_at: '2026-09-04 15:12:15 UTC',
            city: 'Austin',
            country: 'United States',
            description: '<p>a</p>',
            requirements: '<p>b</p>',
          },
        ],
      },
      'hostaway',
    );
    expect(job.url).toBe('https://hostaway.recruitee.com/o/frontend-engineer');
    expect(job.postedAt).toBe(Date.parse('2026-09-04T15:12:15Z'));
  });

  it('drops entries with no usable URL instead of emitting a broken one', () => {
    expect(parse('lever', [{ text: 'No link' }], 'acme')).toEqual([]);
    expect(parse('greenhouse', { jobs: [{ title: 'No id' }] }, 'acme')).toEqual([]);
    expect(parse('ashby', {}, 'acme')).toEqual([]);
    expect(parse('workable', null, 'acme')).toEqual([]);
  });
});

describe('the Workable cross-customer search', () => {
  afterEach(() => vi.unstubAllGlobals());

  const job = (id: string) => ({
    id,
    title: `Frontend Engineer ${id}`,
    url: `https://jobs.workable.com/view/${id}/frontend-engineer`,
    company: { title: 'Acme' },
    created: '2026-09-10T10:22:24.187Z',
    workplace: 'remote',
    location: { city: 'Novi Sad', subregion: 'Vojvodina', countryName: 'Serbia' },
    description: '<p>body</p>',
    requirementsSection: '<p>reqs</p>',
    benefitsSection: '<p>perks</p>',
  });

  it('maps a search result, whose shape differs from a board payload', () => {
    expect(parseWorkableSearchJob(job('abc'))).toEqual({
      url: 'https://jobs.workable.com/view/abc/frontend-engineer',
      title: 'Frontend Engineer abc',
      company: 'Acme',
      postedAt: Date.parse('2026-09-10T10:22:24.187Z'),
      location: 'Novi Sad, Vojvodina, Serbia',
      workType: 'remote',
      descriptionHtml: '<p>body</p><p>reqs</p><p>perks</p>',
    });
  });

  it('drops a result with no URL rather than emitting a broken one', () => {
    expect(parseWorkableSearchJob({ ...job('abc'), url: undefined })).toBeNull();
    expect(parseWorkableSearchJob(null)).toBeNull();
  });

  it('follows the page token and merges terms, asking for what was configured', () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      const page2 = url.includes('pageToken');
      return {
        ok: true,
        json: async () => ({
          jobs: [job(page2 ? `${asked.length}b` : `${asked.length}a`)],
          ...(page2 ? {} : { nextPageToken: 'TOK' }),
        }),
      } as unknown as Response;
    });

    return providerByName('workable')!.listAll!({
      terms: ['react', 'frontend'],
      maxAgeDays: 3,
      remoteOnly: true,
    }).then((jobs) => {
      // Two terms, two pages each, one job per page.
      expect(jobs).toHaveLength(4);
      expect(asked).toHaveLength(4);
      expect(asked[0]).toContain('query=react');
      expect(asked[0]).toContain('day_range=3');
      expect(asked[0]).toContain('workplace=remote');
      expect(asked[1]).toContain('pageToken=TOK');
      expect(asked[2]).toContain('query=frontend');
    });
  });

  it('omits the filters that were not asked for', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return { ok: true, json: async () => ({ jobs: [] }) } as unknown as Response;
    });
    await providerByName('workable')!.listAll!({
      terms: ['react'],
      maxAgeDays: 0,
      remoteOnly: false,
    });
    expect(asked[0]).not.toContain('day_range');
    expect(asked[0]).not.toContain('workplace');
  });

  // A global endpoint that changes shape must cost a slower run, not a gap.
  it('leaves a vendor to its boards when the global search comes back empty', async () => {
    vi.stubGlobal(
      'fetch',
      async () => ({ ok: true, json: async () => ({ jobs: [] }) }) as unknown as Response,
    );
    expect((await __testing.searchGlobally(['react'])).covered.size).toBe(0);

    vi.stubGlobal('fetch', async () => {
      throw new Error('gone');
    });
    expect((await __testing.searchGlobally(['react'])).covered.size).toBe(0);
  });

  it('takes the vendor off the board rotation once its search answers', async () => {
    vi.stubGlobal(
      'fetch',
      async () =>
        ({
          ok: true,
          json: async () => ({ jobs: [job('x')] }),
        }) as unknown as Response,
    );
    const { jobs, covered } = await __testing.searchGlobally(['react']);
    expect(covered.has('workable')).toBe(true);
    expect(jobs.map((j) => j.company)).toEqual(['Acme']);
  });
});

describe('normalizeWorkType', () => {
  it.each([
    ['Remote', 'remote'],
    ['fully remote', 'remote'],
    ['remote-location', 'remote'],
    ['Hybrid', 'hybrid'],
    ['On-site', 'on-site'],
    ['Onsite', 'on-site'],
    ['unspecified', null],
    ['', null],
  ])('maps %s', (raw, expected) => {
    expect(normalizeWorkType(raw)).toBe(expected);
  });
});

describe('the cached posting', () => {
  const job = {
    url: 'https://jobs.lever.co/acme/1',
    title: 'Senior Frontend Engineer',
    company: 'Acme',
    postedAt: Date.parse('2026-09-01T00:00:00Z'),
    location: 'Berlin, Germany',
    workType: 'remote' as WorkType | null,
    descriptionHtml:
      '<h2>About</h2><p>Build things with <b>React</b>.</p><ul><li>TypeScript</li>' +
      '<li>Vite &amp; Vitest</li></ul><p>see </script>x</p>',
  };
  const cache = atsHandler.detailSource as Extract<
    DetailSource,
    { kind: typeof DETAIL_SOURCE.cached }
  >;
  const read = async (j: typeof job) => {
    __testing.jobsByUrl.set(j.url, j);
    try {
      return await cache.read(j.url);
    } finally {
      __testing.jobsByUrl.clear();
    }
  };

  // The simhash fingerprint is taken off `text`; these strings are what the rendered-page
  // path produced on 2026-10-09, so a stored posting still merges with its relisting.
  it('keeps the fingerprint text the rendered page produced', async () => {
    expect((await read(job))!.text).toBe(
      'Senior Frontend Engineer — Acme — Berlin, Germany — Workplace: remote\n\n' +
        'About\nBuild things with React.\nTypeScript\nVite & Vitest\nsee x',
    );
    expect((await read({ ...job, workType: null, location: '', postedAt: 0 }))!.text).toBe(
      'Senior Frontend Engineer — Acme\n\nAbout\nBuild things with React.\nTypeScript\n' +
        'Vite & Vitest\nsee x',
    );
  });

  it('puts the arrangement in the text the classifier reads', async () => {
    expect((await read({ ...job, workType: 'hybrid' }))!.text).toContain('Workplace: hybrid');
  });

  // The vendor handlers each insist on their own DOM (greenhouse wants
  // `.job__description`), so the handler that served the content hands over the facts.
  it('hands over the payload as facts, not a page to parse', async () => {
    expect(await read(job)).toEqual({
      text: expect.any(String),
      title: 'Senior Frontend Engineer',
      company: 'Acme',
      posted: '2026-09-01T00:00:00.000Z',
      description:
        '## About\n\nBuild things with **React**.\n\n-   TypeScript\n-   Vite & Vitest\n\nsee x',
      location: 'Berlin, Germany',
      workTypes: ['remote'],
    });
    expect(await cache.read('https://jobs.lever.co/other/9')).toBeNull();
  });

  it('leaves a missing date, place and arrangement out', async () => {
    const posting = await read({ ...job, workType: null, location: '', postedAt: 0 });
    expect(posting).not.toHaveProperty('posted');
    expect(posting).not.toHaveProperty('location');
    expect(posting).not.toHaveProperty('workTypes');
  });
});

describe('title and age screening', () => {
  const now = Date.parse('2026-09-11T00:00:00Z');
  const job = (postedAt: number) => ({
    url: 'u',
    title: 't',
    company: 'c',
    postedAt,
    location: '',
    workType: null,
    descriptionHtml: '',
  });

  it('keeps a posting the provider gave no date for', () => {
    expect(__testing.withinAgeWindow(job(0), now)).toBe(true);
  });

  it('screens on MAX_AGE_DAYS, the same window as every other source', () => {
    const window = config.maxAgeDays * 86_400_000;
    expect(__testing.withinAgeWindow(job(now - window - 86_400_000), now)).toBe(false);
    expect(__testing.withinAgeWindow(job(now - window + 3_600_000), now)).toBe(true);
  });

  it('matches titles case-insensitively and keeps everything with no terms', () => {
    expect(__testing.matchesTitle('Senior FRONTEND Engineer', ['frontend'], [], 'any')).toBe(true);
    expect(__testing.matchesTitle('Account Executive', ['frontend', 'react'], [], 'any')).toBe(
      false,
    );
    expect(__testing.matchesTitle('Account Executive', [], [], 'any')).toBe(true);
  });

  it('passes a title holding any search title, or every one when the match is "all"', () => {
    expect(__testing.matchesTitle('Firmware Engineer', [], ['Senior', 'Firmware'], 'any')).toBe(
      true,
    );
    expect(__testing.matchesTitle('Firmware Engineer', [], ['Senior', 'Firmware'], 'all')).toBe(
      false,
    );
    expect(
      __testing.matchesTitle('Senior Firmware Engineer', [], ['Senior', 'Firmware'], 'all'),
    ).toBe(true);
    // A page-text keyword still passes a title on its own, whichever the match.
    expect(__testing.matchesTitle('C++ Developer', ['c++'], ['Senior', 'Firmware'], 'all')).toBe(
      true,
    );
    // A short keyword or title counts only as a whole word: "ux" is in "Linux".
    expect(__testing.matchesTitle('Linux Engineer', ['ux'], ['UX Designer'], 'any')).toBe(false);
    expect(__testing.matchesTitle('Storage Engineer', [], ['rag'], 'any')).toBe(false);
  });
});

describe('blacklisted boards', () => {
  const entry = config.blacklistedCompanies[0];

  it('never polls a board whose company is blacklisted', () => {
    expect(entry).toBeTruthy();
    const token = entry.toLowerCase().replace(/\s+/g, '-');
    const boards = [
      { provider: 'lever', token, lastPolledAt: 0, misses: 0, etag: null },
      { provider: 'lever', token: 'acme', lastPolledAt: 9, misses: 0, etag: null },
    ];
    expect(selectDueBoards(boards, 0, 5).map((b) => b.token)).toEqual(['acme']);
  });
});

describe('vendor request limits', () => {
  it('declares only what SmartRecruiters documents, and stays under it', () => {
    // 10 req/s and 8 concurrent are their published caps.
    expect(providerByName('smartrecruiters')!.limits).toEqual({ concurrency: 6, perSecond: 8 });
  });

  it('leaves the vendors publishing no limit on the shared default', () => {
    for (const name of ['greenhouse', 'lever', 'ashby', 'workable', 'recruitee']) {
      expect(providerByName(name)!.limits).toBeUndefined();
    }
  });
});

describe('runPool', () => {
  it('never exceeds the concurrency it was given', async () => {
    let inFlight = 0;
    let peak = 0;
    await runPool(
      Array.from({ length: 30 }, (_, i) => i),
      { concurrency: 4 },
      async () => {
        peak = Math.max(peak, ++inFlight);
        await new Promise((r) => setTimeout(r, 2));
        inFlight--;
      },
    );
    expect(peak).toBe(4);
  });

  // Spaced starts, not batches: 12 starts at 50/s cannot finish inside 220ms.
  it('paces starts to the documented request rate', async () => {
    const t0 = Date.now();
    await runPool(
      Array.from({ length: 12 }, (_, i) => i),
      { concurrency: 12, perSecond: 50 },
      async () => {},
    );
    expect(Date.now() - t0).toBeGreaterThanOrEqual(200);
  });

  it('keeps results in input order regardless of completion order', async () => {
    const out = await runPool([30, 1, 20, 2], { concurrency: 4 }, async (ms) => {
      await new Promise((r) => setTimeout(r, ms));
      return ms;
    });
    expect(out).toEqual([30, 1, 20, 2]);
  });
});

describe('sweep health', () => {
  const board = (provider: string, token: string): AtsBoard => ({
    provider,
    token,
    lastPolledAt: 0,
    misses: 0,
    etag: null,
  });
  const min = __testing.BROKEN_PROVIDER_MIN_BOARDS;
  const boards = (provider: string, n: number) =>
    Array.from({ length: n }, (_, i) => board(provider, `c${i}`));
  // Keyed through boardKey, not a hand-built string: the separator is the
  // registry's business and a test that duplicates it silently stops matching.
  const outcomes = (due: ReturnType<typeof boards>, outcome: PollOutcome, parsed = 0) =>
    new Map(due.map((b) => [boardKey(b), { outcome, jobs: [], parsed }]));
  const answered = (due: ReturnType<typeof boards>, jobs: number) => outcomes(due, 'ok', jobs);

  it('calls a vendor broken when enough boards answer with nothing to parse', () => {
    const due = boards('lever', min);
    expect(__testing.brokenProviders(__testing.tallyProviders(due, answered(due, 0)))).toEqual([
      'lever',
    ]);
  });

  it('does not call it broken on too few boards, or when any parsed', () => {
    const few = boards('lever', min - 1);
    expect(__testing.brokenProviders(__testing.tallyProviders(few, answered(few, 0)))).toEqual([]);
    const due = boards('lever', min);
    expect(__testing.brokenProviders(__testing.tallyProviders(due, answered(due, 1)))).toEqual([]);
  });

  // 304s carry no postings by design, so they must never read as a break.
  it('does not call a vendor broken when its boards all revalidated', () => {
    const due = boards('ashby', min + 3);
    expect(
      __testing.brokenProviders(__testing.tallyProviders(due, outcomes(due, 'unchanged'))),
    ).toEqual([]);
  });

  it('throws only when every poll failed', () => {
    const due = boards('lever', 3);
    const allFailed = outcomes(due, 'error');
    expect(() =>
      __testing.reportSweepHealth(due, __testing.tallyProviders(due, allFailed)),
    ).toThrow(/every one of 3/);
    // One survivor is a bad run, not a broken reader.
    const mixed = new Map(allFailed);
    mixed.set(boardKey(due[0]), { outcome: 'ok', jobs: [], parsed: 1 });
    expect(() =>
      __testing.reportSweepHealth(due, __testing.tallyProviders(due, mixed)),
    ).not.toThrow();
  });
});

describe('board registry', () => {
  const board = (token: string, lastPolledAt = 0, misses = 0): AtsBoard => ({
    provider: 'lever',
    token,
    lastPolledAt,
    misses,
    etag: null,
  });

  it('polls the least recently read first', () => {
    const boards = [board('a', 300), board('b', 100), board('c', 200)];
    expect(selectDueBoards(boards, 2, 5).map((b) => b.token)).toEqual(['b', 'c']);
  });

  it('leaves a retired board out of the rotation without deleting it', () => {
    const boards = [board('dead', 0, 5), board('live', 999)];
    expect(selectDueBoards(boards, 10, 5).map((b) => b.token)).toEqual(['live']);
  });

  it('counts a definitive miss but never a network error', () => {
    expect(applyPollResult(board('a', 0, 2), 'missing', 9)).toEqual(board('a', 9, 3));
    expect(applyPollResult(board('a', 0, 2), 'ok', 9)).toEqual(board('a', 9, 0));
    // An outage must not retire every board it touches.
    expect(applyPollResult(board('a', 0, 2), 'error', 9)).toEqual(board('a', 0, 2));
  });

  it('stores the ETag on a read and keeps the old one through a 304', () => {
    const read = applyPollResult(board('a'), 'ok', 9, 'W/"v1"');
    expect(read.etag).toBe('W/"v1"');
    // A 304 carries no ETag; the stored one must survive to be replayed.
    expect(applyPollResult(read, 'unchanged', 20).etag).toBe('W/"v1"');
    expect(applyPollResult(read, 'unchanged', 20).lastPolledAt).toBe(20);
  });

  it('reads every live board when the limit is 0', () => {
    const boards = [board('a', 300), board('b', 100), board('dead', 0, 5)];
    expect(selectDueBoards(boards, 0, 5).map((b) => b.token)).toEqual(['b', 'a']);
  });
});

describe('the board sweep', () => {
  const saved = { keywords: config.keywords, titles: config.googleSearchKeywords };
  afterEach(() => {
    config.keywords = saved.keywords;
    config.googleSearchKeywords = saved.titles;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const posting = (company: string, id: number, title: string) => ({
    hostedUrl: `https://jobs.lever.co/${company}/${id}`,
    text: title,
    createdAt: Date.now() - 3_600_000,
    categories: { location: 'Remote' },
    description: '<p>body</p>',
  });
  // Lever answers each board with its whole list; every other request (the global searches) gets nothing.
  const serveBoards = (titles: string[]) =>
    vi.stubGlobal('fetch', async (url: string) => {
      const company = /api\.lever\.co\/v0\/postings\/([^?]+)/.exec(url)?.[1];
      const body = company ? titles.map((title, i) => posting(company, i, title)) : { jobs: [] };
      return new Response(JSON.stringify(body), { status: 200 });
    });
  const sweep = async (boardCount: number) => {
    const boards = Array.from({ length: boardCount }, (_, i) => ({
      provider: 'lever',
      token: `co${i}`,
      lastPolledAt: 0,
      misses: 0,
      etag: null,
    }));
    vi.mocked(api.listBoards).mockResolvedValue(boards);
    const logged = vi.spyOn(fmt.atsSweep, 'log');
    const broken = vi.spyOn(fmt.atsProviderBroken, 'log');
    const source = atsHandler.listSource;
    if (source?.kind !== LIST_SOURCE.feed) throw new Error('the ATS handler lists from a feed');
    const links = await source.fetchLinks('https://ats.local/boards');
    return { links, swept: logged.mock.calls[0]?.[0], broken };
  };

  it('keeps the wanted postings and still counts every one a board answered with', async () => {
    config.keywords = ['frontend'];
    config.googleSearchKeywords = [];
    serveBoards(['Account Executive', 'Frontend Engineer', 'Office Manager']);
    const { links, swept } = await sweep(2);
    expect(links.sort()).toEqual(['https://jobs.lever.co/co0/1', 'https://jobs.lever.co/co1/1']);
    expect(swept).toMatchObject({ postings: 6, matching: 2 });
  });

  // Boards full of postings for other roles are a healthy vendor, not a payload that changed shape.
  it('does not call a vendor broken when its boards answer with postings none of which match', async () => {
    config.keywords = ['frontend'];
    config.googleSearchKeywords = [];
    serveBoards(['Account Executive', 'Office Manager']);
    const { links, swept, broken } = await sweep(__testing.BROKEN_PROVIDER_MIN_BOARDS);
    expect(links).toEqual([]);
    expect(swept).toMatchObject({
      postings: 2 * __testing.BROKEN_PROVIDER_MIN_BOARDS,
      matching: 0,
    });
    expect(broken).not.toHaveBeenCalled();
  });
});

describe('a Workable board', () => {
  const saved = { keywords: config.keywords, titles: config.googleSearchKeywords };
  afterEach(() => {
    config.keywords = saved.keywords;
    config.googleSearchKeywords = saved.titles;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const WIDGET = 'https://apply.workable.com/api/v1/widget/accounts/acme?details=true';
  const jobApi = (code: string) => `https://apply.workable.com/api/v1/accounts/acme/jobs/${code}`;
  const widgetJob = (code: string, telecommuting: boolean) => ({
    title: `Frontend Engineer ${code}`,
    shortcode: code,
    shortlink: `https://apply.workable.com/j/${code}`,
    telecommuting,
    published_on: new Date().toISOString().slice(0, 10),
    city: 'Dubai',
    country: 'United Arab Emirates',
    description: '<p>Build the wealth app in React.</p>',
  });
  // The widget says only `telecommuting`; the job's own record names the workplace.
  const serveWorkable = (workplace: Record<string, Response>) => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      requests.push(url);
      if (url === WIDGET) {
        const jobs = [widgetJob('CA582C602D', false), widgetJob('R3M0TE0001', true)];
        return new Response(JSON.stringify({ name: 'Acme', jobs }), { status: 200 });
      }
      return workplace[url] ?? new Response(JSON.stringify({ jobs: [] }), { status: 200 });
    });
    return requests;
  };
  const sweepAndRead = async () => {
    config.keywords = ['frontend'];
    config.googleSearchKeywords = [];
    vi.mocked(api.listBoards).mockResolvedValue([
      { provider: 'workable', token: 'acme', lastPolledAt: 0, misses: 0, etag: null },
    ]);
    const source = atsHandler.listSource;
    const cache = atsHandler.detailSource;
    if (source?.kind !== LIST_SOURCE.feed || cache?.kind !== DETAIL_SOURCE.cached)
      throw new Error('the ATS handler lists from a feed and serves a cache');
    const links = await source.fetchLinks('https://ats.local/boards');
    return Promise.all(links.sort().map(async (url) => ({ url, facts: await cache.read(url) })));
  };

  // Seen 2026-11-24: an on-site Dubai posting with telecommuting false passed as unknown.
  it("reads an unflagged posting's workplace from its own record, so an on-site one is on-site", async () => {
    const requests = serveWorkable({
      [jobApi('CA582C602D')]: new Response(JSON.stringify({ workplace: 'on_site' }), {
        status: 200,
      }),
    });
    const [onSite, remote] = await sweepAndRead();

    expect(onSite.url).toBe('https://apply.workable.com/acme/j/CA582C602D/');
    expect(onSite.facts?.workTypes).toEqual(['on-site']);
    expect(remote.facts?.workTypes).toEqual(['remote']);
    expect(requests).toContain(jobApi('CA582C602D'));
    expect(requests).not.toContain(jobApi('R3M0TE0001'));
  });

  it('keeps the posting with its workplace unknown when that record does not answer', async () => {
    serveWorkable({ [jobApi('CA582C602D')]: new Response('down', { status: 503 }) });
    const [onSite] = await sweepAndRead();

    expect(onSite.facts).toMatchObject({ title: 'Frontend Engineer CA582C602D' });
    expect(onSite.facts).not.toHaveProperty('workTypes');
  });
});
