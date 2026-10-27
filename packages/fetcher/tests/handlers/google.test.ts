import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PROVIDERS } from '#src/ats/providers.js';
import type { SearchPass } from '#src/handlers/google.js';
import type { ExtractContext } from '#src/handlers/types.js';
import { LIST_SOURCE, interactiveExtractOf } from '#src/handlers/types.js';

// The sweep reads the known URLs and registers the ATS boards it finds with the API; unit tests have none.
const api = vi.hoisted(() => ({
  registered: [] as Array<{ provider: string; token: string }>,
  known: [] as string[],
  isRegisterDown: false,
}));
vi.mock('#src/client.js', () => ({
  registerBoards: vi.fn(async (boards: Array<{ provider: string; token: string }>) => {
    if (api.isRegisterDown) throw new Error('API unreachable');
    api.registered.push(...boards);
    return { added: boards.length };
  }),
  knownUrls: vi.fn(async () => [...api.known]),
}));

type GoogleModule = typeof import('#src/handlers/google.js');
type CdpEndpoint = typeof import('#src/cdp-endpoint.js');
type Config = (typeof import('@postingwatch/core/config'))['config'];
interface LoggedEvent {
  event: string;
  fields: Record<string, unknown>;
}

// The handler runs one sweep per process, so every test loads its own copy, and the config and logger it reads.
let google: GoogleModule;
let cdp: CdpEndpoint;
let config: Config;
let logged: LoggedEvent[];
beforeEach(async () => {
  vi.resetModules();
  vi.restoreAllMocks();
  google = await import('#src/handlers/google.js');
  // The search browser's profile, which a real rotation sets here and the sweep names in its log.
  cdp = await import('#src/cdp-endpoint.js');
  ({ config } = await import('@postingwatch/core/config'));
  const fmt = await import('@postingwatch/core/log-formats');
  logged = [];
  fmt.setLogEvent((event, fields) => logged.push({ event, fields }));
  api.registered.length = 0;
  api.known.length = 0;
  api.isRegisterDown = false;
});

const extract = (ctx: ExtractContext) => interactiveExtractOf(google.googleHandler)!(ctx);
const eventsNamed = (event: string) => logged.filter((e) => e.event === event).map((e) => e.fields);

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

describe('buildBoardSearchUrl', () => {
  const now = Date.parse('2026-07-02T12:00:00Z');
  const query = (site: string, pass: SearchPass, days = 3) =>
    new URL(google.buildBoardSearchUrl(site, pass, days, 0, now)).searchParams.get('q');

  beforeEach(() => {
    config.googleSearchKeywords = ['Frontend', 'React Native'];
    config.googleSearchMatch = 'any';
    config.googleExcludedCompanies = ['Jobgether', 'Acme Corp'];
  });

  it('title pass: any spelling in the result title, after:<today − MAX_AGE_DAYS> next to site:', () => {
    expect(query('lever.co', 'title')).toBe(
      'site:lever.co after:2026-06-29 ' +
        '(intitle:"Frontend" OR intitle:"Front End" OR intitle:"React Native") ' +
        '-"Jobgether" -"Acme Corp"',
    );
  });

  // Requiring both spellings of one title would match nothing, so a title's spellings stay OR'd.
  it('title pass with "all": every title, each in any of its spellings', () => {
    config.googleSearchMatch = 'all';
    expect(query('lever.co', 'title')).toBe(
      'site:lever.co after:2026-06-29 ' +
        '(intitle:"Frontend" OR intitle:"Front End") intitle:"React Native" ' +
        '-"Jobgether" -"Acme Corp"',
    );
  });

  it('body pass: any spelling, quoted, anywhere on the page', () => {
    expect(query('lever.co', 'body')).toBe(
      'site:lever.co after:2026-06-29 ("Frontend" OR "Front End" OR "React Native") ' +
        '-"Jobgether" -"Acme Corp"',
    );
  });

  it('body pass with "all": every title, each in any of its spellings', () => {
    config.googleSearchMatch = 'all';
    expect(query('lever.co', 'body')).toBe(
      'site:lever.co after:2026-06-29 ("Frontend" OR "Front End") "React Native" ' +
        '-"Jobgether" -"Acme Corp"',
    );
  });

  it('leaves the exclusions out when none are set', () => {
    config.googleExcludedCompanies = [];
    expect(query('*/jobs/*', 'title')).toBe(
      'site:*/jobs/* after:2026-06-29 ' +
        '(intitle:"Frontend" OR intitle:"Front End" OR intitle:"React Native")',
    );
  });

  it.each([
    ['Frontend', '(intitle:"Frontend" OR intitle:"Front End")', '("Frontend" OR "Front End")'],
    ['fullstack', '(intitle:"fullstack" OR intitle:"Full Stack")', '("fullstack" OR "Full Stack")'],
    ['Backend', '(intitle:"Backend" OR intitle:"Back End")', '("Backend" OR "Back End")'],
    ['Front End', 'intitle:"Front End"', '"Front End"'],
    ['Full-Stack', 'intitle:"Full-Stack"', '"Full-Stack"'],
    ['React', 'intitle:"React"', '"React"'],
    ['Frontend Engineer', 'intitle:"Frontend Engineer"', '"Frontend Engineer"'],
  ])('spells %s as %s in the title pass and %s in the body pass', (keyword, title, body) => {
    config.googleSearchKeywords = [keyword];
    config.googleExcludedCompanies = [];
    expect(query('lever.co', 'title')).toBe(`site:lever.co after:2026-06-29 ${title}`);
    expect(query('lever.co', 'body')).toBe(`site:lever.co after:2026-06-29 ${body}`);
  });

  it('shifts the after date with the age window', () => {
    expect(query('lever.co', 'title', 1)).toContain('after:2026-07-01');
  });

  it('adds &start for deeper pages, omits it for page 1, keeps hl=en', () => {
    const url = (start: number) =>
      new URL(google.buildBoardSearchUrl('lever.co', 'title', 3, start, now)).searchParams;
    expect(url(0).get('start')).toBeNull();
    expect(url(10).get('start')).toBe('10');
    expect(url(0).get('hl')).toBe('en');
  });

  // Live 2026-10-28: the All tab ignored site:/intitle: and answered after: with "did not match";
  // the Web tab honoured all three, and without filter=0 folded fresh postings into "omitted entries".
  it('asks for the Web tab with near-duplicates kept, on every page', () => {
    for (const start of [0, 10]) {
      const params = new URL(google.buildBoardSearchUrl('lever.co', 'title', 3, start, now))
        .searchParams;
      expect(params.get('udm')).toBe('14');
      expect(params.get('filter')).toBe('0');
    }
  });

  it('targets google.com/search so getHandler resolves this handler', () => {
    expect(google.buildBoardSearchUrl('lever.co', 'body', 3, 0, now)).toMatch(
      /^https:\/\/www\.google\.com\/search\?/,
    );
  });
});

// Google reads the first 32 words of a query; a word is a whitespace-separated token of `q`.
describe("the query's word limit", () => {
  const now = Date.parse('2026-07-02T12:00:00Z');
  const query = (pass: SearchPass) =>
    new URL(google.buildBoardSearchUrl('lever.co', pass, 3, 0, now)).searchParams.get('q');
  const words = (q: string | null) => (q ?? '').split(/\s+/).filter(Boolean).length;
  // 2 words of site: and after:, 16 of phrases and 7 ORs between their 8 phrases: 25.
  const FIVE_TITLES = [
    'Frontend',
    'Backend',
    'Fullstack',
    'React Native Developer',
    'Senior Web Platform Engineer',
  ];
  const TITLE_TERMS =
    '(intitle:"Frontend" OR intitle:"Front End" OR intitle:"Backend" OR intitle:"Back End" ' +
    'OR intitle:"Fullstack" OR intitle:"Full Stack" OR intitle:"React Native Developer" ' +
    'OR intitle:"Senior Web Platform Engineer")';

  beforeEach(() => {
    config.googleSearchKeywords = FIVE_TITLES;
    config.googleSearchMatch = 'any';
  });

  it('keeps a query of exactly 32 words whole', () => {
    // 1 + 2 + 3 + 1 = 7 more words.
    config.googleExcludedCompanies = ['Jobgether', 'Acme Corp', 'Big Co Ltd', 'Zeta'];
    const expected =
      `site:lever.co after:2026-06-29 ${TITLE_TERMS} ` +
      '-"Jobgether" -"Acme Corp" -"Big Co Ltd" -"Zeta"';
    expect(words(expected)).toBe(32);
    expect(query('title')).toBe(expected);
  });

  it('drops the exclusions from the last one first', () => {
    // 1 + 2 + 3 + 2 = 8 more words: 33, and without "Zeta Labs" 31.
    config.googleExcludedCompanies = ['Jobgether', 'Acme Corp', 'Big Co Ltd', 'Zeta Labs'];
    expect(query('title')).toBe(
      `site:lever.co after:2026-06-29 ${TITLE_TERMS} -"Jobgether" -"Acme Corp" -"Big Co Ltd"`,
    );
  });

  it('then the spaced spellings from the last keyword, never site:, after: or a keyword', () => {
    config.googleSearchKeywords = [
      ...FIVE_TITLES,
      'Mobile Application Developer',
      'Design Systems Lead',
    ];
    // 25 + 4 + 4 = 33 words before the one exclusion; without it and "Full Stack" (3 words) 30.
    config.googleExcludedCompanies = ['Jobgether'];
    const titleTerms = [
      'Frontend',
      'Front End',
      'Backend',
      'Back End',
      'Fullstack',
      'React Native Developer',
      'Senior Web Platform Engineer',
      'Mobile Application Developer',
      'Design Systems Lead',
    ];
    expect(query('title')).toBe(
      `site:lever.co after:2026-06-29 (${titleTerms.map((t) => `intitle:"${t}"`).join(' OR ')})`,
    );
    expect(query('body')).toBe(
      `site:lever.co after:2026-06-29 (${titleTerms.map((t) => `"${t}"`).join(' OR ')})`,
    );
  });

  it('warns once per sweep, naming what it dropped', async () => {
    config.googleSearchKeywords = [
      ...FIVE_TITLES,
      'Mobile Application Developer',
      'Design Systems Lead',
    ];
    config.googleExcludedCompanies = ['Jobgether'];

    await extract(makeCtx(() => []).ctx);

    expect(eventsNamed('googleQueryTrimmed')).toEqual([
      { dropped: ['-"Jobgether"', '"Full Stack"'] },
    ]);
  });

  it('warns about nothing when every query fits', async () => {
    await extract(makeCtx(() => []).ctx);

    expect(eventsNamed('googleQueryTrimmed')).toEqual([]);
  });
});

describe('extractResultLinks', () => {
  const links = () => google.extractResultLinks(fixture('google-list.html'));

  it('extracts the organic ATS result links', () => {
    expect(links()).toContain(
      'https://jobs.ashbyhq.com/pine-otter/64da367c-62ff-4f1e-b943-6bf4f53c665b',
    );
    expect(links()).toContain(
      'https://willow-atlas.teamtailor.com/jobs/77685743-frontend-developer-react-middle',
    );
    expect(links()).toContain(
      'https://topaz-marsh.co/jobs/senior-frontend-shopify-engineer-2c37d8c86f65',
    );
  });

  it('unwraps /url?q= redirect links', () => {
    expect(links()).toContain('https://jobs.lever.co/acme/48179615-99982006-uuid');
  });

  it('strips #:~:text fragments and deduplicates', () => {
    const all = links();
    expect(new Set(all).size).toBe(all.length);
    expect(all.every((u) => !u.includes('#'))).toBe(true);
    expect(all.filter((u) => u.startsWith('https://jobs.ashbyhq.com/pine-otter/')).length).toBe(1);
  });

  it('excludes google chrome, gstatic, youtube, and bare-domain links', () => {
    expect(links().some((u) => /google\.|gstatic|youtube/.test(u))).toBe(false);
    expect(links()).not.toContain('https://www.linkedin.com/');
  });
});

describe('googleHandler config', () => {
  it('runs on the search browser, per-domain details, one worker, entries in series', () => {
    const handler = google.googleHandler;
    expect(handler.useSearchBrowser).toBe(true);
    expect(handler.perDomainDetailFetch).toBe(true);
    expect(handler.skipTextBlockCheck).toBe(true);
    expect(handler.maxFetchWorkers).toBe(1);
    expect(handler.serialEntries).toBe(true);
    // The handler drives the sweep itself; a page parser would replace it.
    expect(handler.listSource?.kind).toBe(LIST_SOURCE.interactive);
    expect(handler.parseListPageLinks).toBeUndefined();
  });
});

interface Serp {
  site: string;
  pass: SearchPass;
  start: number;
}

function parseSerp(href: string): Serp {
  const url = new URL(href);
  const q = url.searchParams.get('q') ?? '';
  return {
    site: q.match(/site:(\S+)/)?.[1] ?? '',
    pass: q.includes('intitle:') ? 'title' : 'body',
    start: Number(url.searchParams.get('start') ?? 0),
  };
}

const isWildcard = (site: string) => site.includes('*');
const landingUrl = () => google.googleHandler.resolveUrl!('https://www.google.com/search');
/** The query the scraper lands on, which the sweep reads first. */
const isFirstQuery = (p: Serp) => {
  const first = parseSerp(landingUrl());
  return p.site === first.site && p.pass === first.pass;
};
const firstQueryStarts = (navigations: Serp[]) =>
  navigations.filter(isFirstQuery).map((p) => p.start);
// Two links no other page holds, so every page of it is all new.
const freshPage = (p: Serp) => [
  `https://acme.com/careers/${p.pass}-${p.site}-${p.start}-a`,
  `https://acme.com/careers/${p.pass}-${p.site}-${p.start}-b`,
];

interface CtxOptions {
  landed?: string;
  /** Each /goto wrapper's redirect target, as the search tab's own request reads it. */
  redirects?: Record<string, string>;
  /** A wall that never lifts on these pages, on top of `blockedOnNav`. */
  isWalledAt?: (page: Serp, profile: number) => boolean;
  /** Google's "did not match any documents" text is on the page. */
  hasNoMatchText?: (page: Serp, profile: number) => boolean;
  /** The page holds Google's results container; true unless set. */
  hasResultsBox?: (page: Serp) => boolean;
  /** A pool of this many search profiles, rotated in order; absent, the context has no rotation hook. */
  pool?: number;
  hasNext?: (page: Serp) => boolean;
  /** A Next click on this page finds nothing to click. */
  isClickDead?: (page: Serp) => boolean;
  /** `location.href` reads the old page this many times after a Next click. */
  navDelayReads?: number;
  blockedOnNav?: number;
  clearWallAfterChecks?: number;
  /** Absent mirrors a non-auto mode, where the hook clicks nothing. */
  solver?: 'clears' | 'clicks';
}

// Fake ExtractContext: the tab starts on `landed` (where the scraper navigated), records
// every page load and answers the SERP, wall and #pnnext reads for the page and profile it is on.
function makeCtx(serp: (page: Serp, profile: number) => string[], opts: CtxOptions = {}) {
  let href = opts.landed ?? landingUrl();
  let pending: { href: string; reads: number } | null = null;
  const profileDirs = Array.from(
    { length: opts.pool ?? 1 },
    (_, i) => `/profiles/google-profile-${i + 1}`,
  );
  let profile = 0;
  cdp.setSearchProfileDir(profileDirs[0]);
  const navigations: Serp[] = [parseSerp(href)];
  // Each page load with the index of the profile it was made on.
  const visits: Array<Serp & { profile: number }> = [{ ...parseSerp(href), profile }];
  const assigned: Serp[] = [];
  // 'load' per page load, 'scroll' and 'click' as the sweep acts, and whatever a test adds.
  const events: string[] = ['load'];
  const alerts: string[] = [];
  const emitted: string[][] = [];
  // 'on'/'off' as withSoundOn opens and closes, 'alert' for an alert sent meanwhile.
  const sound: string[] = [];
  let solveCalls = 0;
  let solverCleared = false;
  // How many times the /sorry check has fired; the wall lifts past `clearWallAfterChecks`.
  let wallChecks = 0;
  const load = (next: string) => {
    href = next;
    navigations.push(parseSerp(href));
    visits.push({ ...parseSerp(href), profile });
    events.push('load');
  };
  const readHref = () => {
    if (pending && pending.reads-- <= 0) {
      load(pending.href);
      pending = null;
    }
    return href;
  };
  const isWalled = () => {
    if (opts.isWalledAt?.(parseSerp(href), profile)) return true;
    const walled = opts.blockedOnNav != null && navigations.length >= opts.blockedOnNav;
    if (!walled || solverCleared) return false;
    wallChecks++;
    return opts.clearWallAfterChecks == null || wallChecks <= opts.clearWallAfterChecks;
  };
  const evaluate = async (expr: string): Promise<unknown> => {
    const assign = expr.match(/^location\.assign\((".*")\)$/);
    if (assign) {
      load(JSON.parse(assign[1]) as string);
      assigned.push(navigations.at(-1)!);
      return undefined;
    }
    if (expr === 'location.href') return readHref();
    if (expr.includes('unusual traffic')) return isWalled();
    if (expr.includes('#pnnext')) return (opts.hasNext ?? (() => true))(parseSerp(href));
    if (expr.includes('did not match any documents'))
      return opts.hasNoMatchText?.(parseSerp(href), profile) ?? false;
    if (expr.includes("'#search, #rso'")) return opts.hasResultsBox?.(parseSerp(href)) ?? true;
    return serp(parseSerp(href), profile);
  };
  // A pool of one is no pool: the real hook returns without relaunching anything.
  const rotateSearchProfile = async () => {
    if (profileDirs.length <= 1) return;
    profile = (profile + 1) % profileDirs.length;
    cdp.setSearchProfileDir(profileDirs[profile]);
    events.push('rotate');
  };
  if (opts.pool !== undefined) config.searchProfileDirs = profileDirs;
  // Google's "Next" link: the same query, ten results on.
  const humanClick = async (selector: string) => {
    if (selector !== '#pnnext' || opts.isClickDead?.(parseSerp(href))) return false;
    events.push('click');
    const next = new URL(href);
    next.searchParams.set('start', String(parseSerp(href).start + 10));
    if (opts.navDelayReads) pending = { href: next.toString(), reads: opts.navDelayReads };
    else load(next.toString());
    return true;
  };
  // Every wrapper the sweep asked the tab to resolve, in order.
  const redirectReads: string[] = [];
  const ctx = {
    evaluate,
    humanClick,
    readRedirect: async (url: string) => {
      redirectReads.push(url);
      return opts.redirects?.[url] ?? null;
    },
    sleep: async () => {},
    waitMs: 0,
    waitFor: async () => true,
    humanScroll: async () => {
      events.push('scroll');
    },
    emitLinks: (urls: string[]) => emitted.push(urls),
    alertChallenge: async (message: string) => {
      alerts.push(message);
      sound.push('alert');
    },
    withSoundOn: async <T>(wait: () => Promise<T>) => {
      sound.push('on');
      try {
        return await wait();
      } finally {
        sound.push('off');
      }
    },
    solveChallenge: async () => {
      solveCalls++;
      if (!opts.solver) return false;
      if (opts.solver === 'clears') solverCleared = true;
      return true;
    },
    rotateSearchProfile: opts.pool === undefined ? undefined : rotateSearchProfile,
  } as unknown as ExtractContext;
  return {
    ctx,
    navigations,
    visits,
    profileNames: profileDirs.map((dir) => path.basename(dir)),
    assigned,
    events,
    alerts,
    emitted,
    sound,
    solveCalls: () => solveCalls,
    redirectReads,
  };
}

describe('googleHandler.interactiveExtract', () => {
  it('aggregates links across queries, each returned once', async () => {
    const { ctx } = makeCtx((p) => {
      if (p.site === 'lever.co' && p.pass === 'body' && p.start === 0)
        return ['https://acme.com/careers/aaa', 'https://acme.com/careers/ddd'];
      if (!isFirstQuery(p)) return [];
      if (p.start === 0)
        return [
          'https://acme.com/careers/aaa',
          'https://acme.com/careers/bbb',
          'https://acme.com/careers/aaa#:~:text=x', // dup fragment
          'https://www.google.com/preferences', // chrome, dropped
        ];
      return p.start === 10 ? ['https://acme.com/careers/ccc'] : [];
    });

    const links = await extract(ctx);

    expect(links).toEqual([
      'https://acme.com/careers/aaa',
      'https://acme.com/careers/bbb',
      'https://acme.com/careers/ccc',
      'https://acme.com/careers/ddd',
    ]);
  });

  it('runs the title pass over every target, then the body pass over the vendors only', async () => {
    const { ctx, navigations } = makeCtx(() => []);

    await extract(ctx);

    const passes = navigations.map((p) => p.pass);
    expect(passes.indexOf('body')).toBeGreaterThan(0);
    expect(passes.slice(passes.indexOf('body')).every((pass) => pass === 'body')).toBe(true);
    const titleSites = [
      ...new Set(navigations.filter((p) => p.pass === 'title').map((p) => p.site)),
    ];
    const bodySites = [...new Set(navigations.filter((p) => p.pass === 'body').map((p) => p.site))];
    expect(titleSites.some(isWildcard)).toBe(true);
    expect(bodySites.some(isWildcard)).toBe(false);
    expect(bodySites).toEqual(titleSites.filter((site) => !isWildcard(site)));
  });

  describe('the vendor targets', () => {
    const vendorSites = async () => {
      const { ctx, navigations } = makeCtx(() => [], { hasNext: () => false });
      await extract(ctx);
      return navigations.filter((p) => p.pass === 'body').map((p) => p.site);
    };
    // `site:a.b` returns every host under a.b as well.
    const isUnder = (host: string, site: string) => host === site || host.endsWith(`.${site}`);

    it('cover every board domain a feed reader declares', async () => {
      const searched = await vendorSites();
      const declared = PROVIDERS.flatMap((p) => p.searchSites ?? []);

      expect(declared.length).toBeGreaterThan(0);
      for (const site of declared)
        expect(
          searched.some((s) => isUnder(site, s)),
          site,
        ).toBe(true);
    });

    it('include iCIMS and Workday, which have no feed reader', async () => {
      expect(await vendorSites()).toEqual(
        expect.arrayContaining(['icims.com', 'myworkdayjobs.com']),
      );
    });

    it('never search a domain another target already covers', async () => {
      const searched = await vendorSites();

      for (const site of searched) {
        expect(
          searched.filter((other) => isUnder(site, other)),
          site,
        ).toEqual([site]);
      }
    });
  });

  describe('paging', () => {
    it('reads on past a page of known links, and stops after two in a row', async () => {
      api.known.push('https://acme.com/careers/k1', 'https://acme.com/careers/k2');
      const { ctx, navigations } = makeCtx((p) => {
        if (!isFirstQuery(p)) return [];
        if (p.start === 0) return ['https://acme.com/careers/k1'];
        return p.start === 10 ? ['https://acme.com/careers/k2'] : freshPage(p);
      });

      await extract(ctx);

      expect(firstQueryStarts(navigations)).toEqual([0, 10]);
    });

    it('starts the count again after a page with a new link', async () => {
      const known = ['k1', 'k2', 'k3'].map((id) => `https://acme.com/careers/${id}`);
      api.known.push(...known);
      const pages = [[known[0]], ['https://acme.com/careers/n1'], [known[1]], [known[2]]];
      const { ctx, navigations } = makeCtx((p) =>
        isFirstQuery(p) ? (pages[p.start / 10] ?? freshPage(p)) : [],
      );

      await extract(ctx);

      expect(firstQueryStarts(navigations)).toEqual([0, 10, 20, 30]);
    });

    it('stops at a page without #pnnext', async () => {
      const { ctx, navigations } = makeCtx((p) => (isFirstQuery(p) ? freshPage(p) : []), {
        hasNext: (p) => p.start < 20,
      });

      await extract(ctx);

      expect(firstQueryStarts(navigations)).toEqual([0, 10, 20]);
    });

    it('reads at most fifteen pages of one query', async () => {
      const { ctx, navigations } = makeCtx((p) => (isFirstQuery(p) ? freshPage(p) : []));

      await extract(ctx);

      expect(firstQueryStarts(navigations)).toEqual(Array.from({ length: 15 }, (_, i) => i * 10));
    });

    // A direct start= load is the load-then-jump Google flags; the Next click carries a referer.
    it('turns pages by clicking Next, never by loading a start= address', async () => {
      const { ctx, navigations, assigned } = makeCtx((p) => (isFirstQuery(p) ? freshPage(p) : []), {
        hasNext: (p) => p.start < 30,
      });

      await extract(ctx);

      expect(firstQueryStarts(navigations)).toEqual([0, 10, 20, 30]);
      expect(assigned.filter((p) => p.start > 0)).toEqual([]);
    });

    it('scrolls through each page before clicking Next', async () => {
      const { ctx, events } = makeCtx((p) => (isFirstQuery(p) ? freshPage(p) : []), {
        hasNext: (p) => isFirstQuery(p) && p.start < 30,
      });

      await extract(ctx);

      const pagesClicked = events
        .join(' ')
        .split('load')
        .filter((page) => page.includes('click'));
      expect(pagesClicked).toHaveLength(3);
      for (const page of pagesClicked) expect(page).toMatch(/scroll.*click/);
    });

    it('ends the query when Next cannot be clicked, and goes on to the next one', async () => {
      const { ctx, navigations } = makeCtx((p) => (isFirstQuery(p) ? freshPage(p) : []), {
        isClickDead: isFirstQuery,
      });

      await extract(ctx);

      expect(firstQueryStarts(navigations)).toEqual([0]);
      expect(navigations.some((p) => !isFirstQuery(p))).toBe(true);
      // Reading the unchanged page again would count loads that never happened.
      expect(eventsNamed('googleSweepDone')[0]?.pages).toBe(navigations.length);
    });

    it('reads the next page only once the click has navigated', async () => {
      const { ctx } = makeCtx((p) => (isFirstQuery(p) ? freshPage(p) : []), {
        hasNext: (p) => p.start < 10,
        navDelayReads: 2,
      });

      const links = await extract(ctx);

      const second = landingUrl().replace(/$/, '&start=10');
      expect(links).toEqual(expect.arrayContaining(freshPage(parseSerp(second))));
    });
  });

  describe('which links are new', () => {
    const sweepDone = () => eventsNamed('googleSweepDone')[0];

    it('counts a link the store holds, tracking parameters aside, as known', async () => {
      const page = [
        'https://acme.com/careers/a',
        'https://acme.com/careers/b?utm_source=google',
        'https://acme.com/careers/c',
      ];
      api.known.push('https://acme.com/careers/a', 'https://acme.com/careers/b');
      const { ctx } = makeCtx((p) => (isFirstQuery(p) && p.start === 0 ? page : []));

      await extract(ctx);

      expect(sweepDone().newLinks).toBe(1);
    });

    it('counts an apply-form link whose posting the store holds as known', async () => {
      const posting = 'https://jobs.lever.co/acme/6f1c2b9e-0d4a-4c1e-9a77-1d2e3f4a5b6c';
      api.known.push(posting);
      const { ctx } = makeCtx((p) =>
        isFirstQuery(p) && p.start === 0 ? [`${posting}/apply`] : [],
      );

      await extract(ctx);

      expect(sweepDone().newLinks).toBe(0);
    });

    it('takes a posting once when its apply form is listed beside it', async () => {
      const posting = 'https://jobs.lever.co/acme/6f1c2b9e-0d4a-4c1e-9a77-1d2e3f4a5b6c';
      const { ctx, emitted } = makeCtx((p) =>
        isFirstQuery(p) && p.start === 0 ? [posting, `${posting}/apply`] : [],
      );

      expect(await extract(ctx)).toEqual([posting]);
      expect(emitted.flat()).toEqual([posting]);
      expect(sweepDone().newLinks).toBe(1);
    });

    it('neither counts nor hands on a blacklisted link or a file', async () => {
      config.blacklistedUrls = ['spam.example'];
      const kept = 'https://acme.com/careers/kept';
      const page = ['https://spam.example/jobs/1', 'https://acme.com/files/role.pdf', kept];
      const { ctx, emitted } = makeCtx((p) => (isFirstQuery(p) && p.start === 0 ? page : []));

      expect(await extract(ctx)).toEqual([kept]);
      expect(emitted.flat()).toEqual([kept]);
      expect(sweepDone().newLinks).toBe(1);
    });

    it('does not count links an earlier query found as new', async () => {
      const page = ['https://acme.com/careers/a', 'https://acme.com/careers/b'];
      const { ctx } = makeCtx((p) => (p.site === 'lever.co' && p.start === 0 ? page : []));

      expect(await extract(ctx)).toEqual(page);

      // Both passes of lever.co list the two links; only the first pass's are new.
      expect(sweepDone().newLinks).toBe(page.length);
    });
  });

  it('streams every link it returns while the sweep runs', async () => {
    const { ctx, emitted } = makeCtx((p) => (p.site === 'lever.co' ? freshPage(p) : []), {
      hasNext: (p) => p.start < 10,
    });

    const links = await extract(ctx);

    expect(links.length).toBeGreaterThan(0);
    expect(emitted.length).toBeGreaterThan(1);
    expect(new Set(emitted.flat())).toEqual(new Set(links));
  });

  it('reads the first query off the page the scraper landed on instead of loading it again', async () => {
    // Google adds its own parameters to the landed URL; only the query decides.
    const landed = `${landingUrl()}&sei=x1`;
    const { ctx, navigations, assigned } = makeCtx(() => [], { landed });

    await extract(ctx);

    expect(isFirstQuery(navigations[0]) && navigations[0].start === 0).toBe(true);
    expect(assigned.filter((p) => isFirstQuery(p) && p.start === 0)).toEqual([]);
  });

  it('loads the first query when the landed page holds another', async () => {
    const { ctx, assigned } = makeCtx(() => [], {
      landed: 'https://www.google.com/search?q=postingwatch',
    });

    await extract(ctx);

    expect(assigned[0]).toEqual(parseSerp(landingUrl()));
  });

  // These vendors cannot enumerate their own customers, so a result naming a
  // board we don't hold is the only route to that employer's other postings.
  // The link itself still goes through — the scraper's dedup settles the overlap.
  it('registers the board behind an ATS result and still returns the link', async () => {
    const urls = [
      'https://jobs.lever.co/acme/aaa',
      'https://job-boards.greenhouse.io/beta/jobs/99',
      // No account in the path, so no board to register.
      'https://jobs.workable.com/view/abc/senior-engineer',
      'https://acme.com/careers/self-hosted',
    ];
    const { ctx } = makeCtx((p) => (p.site === 'lever.co' && p.start === 0 ? urls : []));

    expect(await extract(ctx)).toEqual(urls);
    expect(api.registered).toEqual([
      { provider: 'lever', token: 'acme' },
      { provider: 'greenhouse', token: 'beta' },
    ]);
  });

  it('goes on with the sweep when the API cannot register a board', async () => {
    api.isRegisterDown = true;
    const board = 'https://jobs.lever.co/acme/aaa';
    const later = 'https://acme.com/careers/later';
    const { ctx } = makeCtx((p) => {
      if (p.start > 0) return [];
      if (isFirstQuery(p)) return [board];
      return isWildcard(p.site) ? [later] : [];
    });

    expect(await extract(ctx)).toEqual([board, later]);
    expect(eventsNamed('googleSweepDone')).toHaveLength(1);
  });

  it('reports the finished sweep: links, page loads, new links and boards', async () => {
    const urls = ['https://jobs.lever.co/acme/aaa', 'https://acme.com/careers/x'];
    api.known.push(urls[1]);
    const { ctx, navigations } = makeCtx((p) => (isFirstQuery(p) ? urls : []), {
      hasNext: () => false,
    });

    await extract(ctx);

    expect(eventsNamed('googleSweepDone')).toEqual([
      { links: 2, pages: navigations.length, newLinks: 1, boards: 1 },
    ]);
  });

  it('bails out with partial links and no closing report when a /sorry wall is not solved in time', async () => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 20; // don't wait the real 60s in tests
    const { ctx, navigations } = makeCtx(
      (p) => (isFirstQuery(p) && p.start === 0 ? freshPage(p) : []),
      { blockedOnNav: 2 }, // wall never clears
    );

    const links = await extract(ctx);

    // Links gathered before the wall are still returned, not discarded.
    expect(links).toEqual(freshPage(parseSerp(landingUrl())));
    // Stops at the walled page — nothing past the wall is loaded.
    expect(navigations).toHaveLength(2);
    expect(eventsNamed('googleSweepDone')).toEqual([]);
  });

  it('gives no closing report when a profile rotation fails', async () => {
    config.searchesPerProfile = 1;
    const { ctx } = makeCtx(() => [], { pool: 2 });
    ctx.rotateSearchProfile = async () => {
      throw new Error('browser did not start');
    };

    await extract(ctx);

    expect(eventsNamed('googleSweepDone')).toEqual([]);
  });

  it('rotates the search profile every N page loads', async () => {
    // A cap of 3 leaves the jittered threshold nowhere to go but 3.
    config.searchesPerProfile = 3;
    const { ctx, events } = makeCtx((p) => (isFirstQuery(p) ? freshPage(p) : []), {
      hasNext: (p) => p.start < 20,
      pool: 2,
    });

    await extract(ctx);

    // Three pages of the first query fill the profile before any other query runs.
    expect(events.filter((e) => e === 'load' || e === 'rotate').slice(0, 4)).toEqual([
      'load',
      'load',
      'load',
      'rotate',
    ]);
    expect(events.filter((e) => e === 'rotate').length).toBeGreaterThan(1);
  });

  it('never rotates after the last query, where that profile would go unused', async () => {
    // A threshold of one page and one page per query: every query but the last is followed by a rotation.
    config.searchesPerProfile = 1;
    const { ctx, events } = makeCtx(() => [], { hasNext: () => false, pool: 2 });

    await extract(ctx);

    const loads = events.filter((e) => e === 'load').length;
    expect(events.filter((e) => e === 'rotate')).toHaveLength(loads - 1);
    expect(events.at(-1)).toBe('load');
  });

  it('resolves /goto wrappers through the search tab, once per wrapper', async () => {
    // Google's SERP anchors carry an encrypted /goto?url=<blob>; only the 302
    // Location has the real URL, so the sweep is empty without this.
    const nodeFetch = vi.fn();
    vi.stubGlobal('fetch', nodeFetch);
    try {
      const { ctx, redirectReads } = makeCtx(
        (p) =>
          p.site === 'lever.co'
            ? [
                'https://www.google.com/goto?url=AAA',
                'https://www.google.com/goto?url=AAA', // duplicate wrapper: one request
                'https://www.google.com/goto?url=BBB',
                'https://www.google.com/goto?url=CCC',
                'https://www.google.com/goto?url=DDD', // no Location: dropped
              ]
            : [],
        {
          redirects: {
            'https://www.google.com/goto?url=AAA': 'https://acme.com/careers/aaa',
            'https://www.google.com/goto?url=BBB': 'https://acme.com/careers/bbb',
            'https://www.google.com/goto?url=CCC': 'https://www.google.com/', // chrome, still dropped
          },
        },
      );

      const links = await extract(ctx);

      expect(links).toEqual(['https://acme.com/careers/aaa', 'https://acme.com/careers/bbb']);
      // Resolved wrappers are cached for the sweep: later pages repeat them for free.
      expect(redirectReads.filter((u) => u.endsWith('AAA'))).toHaveLength(1);
      // A cookieless request from Node beside the browser's own searches marks the IP (2026-10-28).
      expect(nodeFetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not rotate when no profile pool is configured (rotateSearchProfile absent)', async () => {
    // makeCtx never sets rotateSearchProfile — mirrors a single-profile setup.
    const { ctx } = makeCtx((p) => (p.site === 'lever.co' ? ['https://acme.com/careers/x1'] : []));
    // Must complete the whole sweep without throwing on the missing optional hook.
    expect(await extract(ctx)).toEqual(['https://acme.com/careers/x1']);
  });

  it('resumes the sweep after a /sorry wall is solved manually', async () => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 5000;
    const { ctx, navigations } = makeCtx(walledSerp, {
      // Wall appears on the first query's page 2 (load #2) and clears after the first poll.
      blockedOnNav: 2,
      clearWallAfterChecks: 1,
    });

    const links = await extract(ctx);

    // 'bbb' only comes from the walled page — its presence proves the sweep
    // resumed and re-sampled that query after the wall cleared.
    expect(links).toEqual(WALLED_LINKS);
    // The walled page is loaded twice: once when it walled, once on resume.
    expect(navigations.filter((p) => isFirstQuery(p) && p.start === 10)).toHaveLength(2);
  });
});

const WALLED_LINKS = [
  'https://acme.com/careers/aaa',
  'https://acme.com/careers/aab',
  'https://acme.com/careers/bbb',
];
// Page 1 is fresh enough to read on; page 2, the walled one, holds the one link only it has.
const walledSerp = (p: Serp) => {
  if (!isFirstQuery(p)) return [];
  if (p.start === 0) return WALLED_LINKS.slice(0, 2);
  return p.start === 10 ? WALLED_LINKS.slice(2) : [];
};

describe('googleHandler bot wall in auto mode', () => {
  it('resumes the sweep on a solver-cleared wall without waking anyone', async () => {
    config.botBypass.mode = 'auto';
    config.botBypass.manualTimeoutMs = 5000;
    const { ctx, alerts, solveCalls } = makeCtx(walledSerp, {
      blockedOnNav: 2,
      solver: 'clears',
    });

    const links = await extract(ctx);

    expect(solveCalls()).toBe(1);
    // 'bbb' only comes from the walled query, so it proves the sweep resumed.
    expect(links).toEqual(WALLED_LINKS);
    expect(alerts).toEqual([]);
  });

  it('wakes the user when the wall outlasts the solver window', async () => {
    // What reCAPTCHA does with an image grid: clicked, still blocked.
    config.botBypass.mode = 'auto';
    config.botBypass.manualTimeoutMs = 120_000;
    // One check detects the wall, then it holds past the solver's window and is
    // found gone only by the manual poll.
    const { ctx, alerts, sound, solveCalls } = makeCtx(walledSerp, {
      blockedOnNav: 2,
      clearWallAfterChecks: 50,
      solver: 'clicks',
    });

    const links = await extract(ctx);

    expect(solveCalls()).toBe(1);
    expect(alerts).toHaveLength(1);
    // The solve and the user's wait both run with the browser's sound on.
    expect(sound).toEqual(['on', 'alert', 'off']);
    expect(links).toEqual(WALLED_LINKS);
  });

  // Logs of 2026-09-21/22: seven solved walls lifted 6-11 s after the click and
  // woke the user every time, when the sweep looked once after 2 s.
  it('waits out a wall that lifts seconds after the click without waking anyone', async () => {
    config.botBypass.mode = 'auto';
    config.botBypass.manualTimeoutMs = 120_000;
    // One check detects the wall; it lifts on the eighth one-second poll.
    const { ctx, alerts } = makeCtx(walledSerp, {
      blockedOnNav: 2,
      clearWallAfterChecks: 8,
      solver: 'clicks',
    });

    const links = await extract(ctx);

    expect(alerts).toEqual([]);
    expect(links).toEqual(WALLED_LINKS);
  });

  it('never clicks in manual mode', async () => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 5000;
    // No `solver`, so the hook returns false exactly as it does outside auto.
    const { ctx, alerts } = makeCtx(walledSerp, { blockedOnNav: 2, clearWallAfterChecks: 1 });

    await extract(ctx);

    expect(alerts).toHaveLength(1);
  });
});

const queryOf = (p: Serp) => ({ pass: p.pass, site: p.site });
/** How many times each query's page 1 was loaded. */
const firstPageReads = (visits: Serp[]) => {
  const reads = new Map<string, number>();
  for (const v of visits.filter((p) => p.start === 0)) {
    const key = `${v.pass} ${v.site}`;
    reads.set(key, (reads.get(key) ?? 0) + 1);
  }
  return [...reads.values()];
};
// A result that is no posting: the page has results, none of them new.
const FILE_RESULT = ['https://acme.com/files/benefits-guide.pdf'];

describe('the verdict on a results page', () => {
  const firstPage = () => eventsNamed('googlePage')[0];

  it("reads Google's no-match answer as empty", async () => {
    const { ctx } = makeCtx(() => [], { hasNoMatchText: () => true, hasResultsBox: () => false });

    await extract(ctx);

    expect(firstPage()).toMatchObject({ page: 1, links: 0, verdict: 'empty' });
  });

  it('reads a results box with no result link in it as empty', async () => {
    const { ctx } = makeCtx(() => ['https://www.google.com/preferences']);

    await extract(ctx);

    expect(firstPage()).toMatchObject({ page: 1, links: 0, verdict: 'empty' });
  });

  it('reads a page with result links as results', async () => {
    const { ctx } = makeCtx(freshPage, { hasNext: () => false });

    await extract(ctx);

    expect(firstPage()).toMatchObject({ page: 1, links: 2, verdict: 'results' });
  });

  // Neither Google's answer nor its results box, as on a consent screen: no verdict on the query.
  it('reads a page with neither results nor the no-match answer as results', async () => {
    const { ctx } = makeCtx(() => [], { hasResultsBox: () => false });

    await extract(ctx);

    expect(firstPage()).toMatchObject({ page: 1, links: 0, verdict: 'results' });
  });

  it('ends a query whose later page is empty, and does not count it against the profile', async () => {
    const made = makeCtx((p) => (p.start === 0 ? freshPage(p) : []), { pool: 2 });

    await extract(made.ctx);

    expect(firstQueryStarts(made.navigations)).toEqual([0, 10]);
    expect(eventsNamed('googleSoftBlock')).toEqual([]);
  });
});

describe('a profile that answers every query with no results', () => {
  // The rotation threshold jitters through Math.random; at its top no profile fills up here.
  beforeEach(() => {
    config.searchesPerProfile = 1000;
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
  });
  const softBlocks = () => eventsNamed('googleSoftBlock');

  it('rotates after two empty first pages in a row and reads both queries again on the next profile', async () => {
    const made = makeCtx((p, profile) => (profile === 0 ? [] : freshPage(p)), {
      hasNext: () => false,
      pool: 3,
    });

    const links = await extract(made.ctx);

    const [first, second] = made.visits;
    expect([first.profile, second.profile]).toEqual([0, 0]);
    const retried = made.visits.filter((v) => v.profile === 1).slice(0, 2);
    expect(retried.map(queryOf)).toEqual([first, second].map(queryOf));
    expect(links).toEqual(expect.arrayContaining([...freshPage(first), ...freshPage(second)]));
    expect(softBlocks()).toEqual([
      { profile: made.profileNames[0], queries: [first, second].map(queryOf), outcome: 'rotated' },
    ]);
    expect(eventsNamed('googleSweepDone')).toHaveLength(1);
  });

  it('takes a query empty on two profiles in a row as empty, and never reads it a third time', async () => {
    const made = makeCtx(() => [], { hasNext: () => false, pool: 3 });

    await extract(made.ctx);

    expect(Math.max(...firstPageReads(made.navigations))).toBe(2);
  });

  it('rotates at most once per pool profile in a sweep, then warns and reads on', async () => {
    const made = makeCtx(() => [], { hasNext: () => false, pool: 2 });

    await extract(made.ctx);

    const rotations = config.searchProfileDirs.length;
    expect(made.events.filter((e) => e === 'rotate')).toHaveLength(rotations);
    expect(softBlocks().filter((e) => e.outcome === 'rotated')).toHaveLength(rotations);
    expect(softBlocks().at(-1)).toMatchObject({ outcome: 'budget spent' });
    expect(eventsNamed('googleSweepDone')).toHaveLength(1);
  });

  it.each([
    ['no rotation hook', undefined],
    ['a pool of one', 1],
  ])('with %s, warns and reads every query once', async (_, pool) => {
    const made = makeCtx(() => [], { hasNext: () => false, pool });

    await extract(made.ctx);

    expect(made.events).not.toContain('rotate');
    expect(new Set(firstPageReads(made.navigations))).toEqual(new Set([1]));
    expect(softBlocks().length).toBeGreaterThan(0);
    expect(softBlocks().every((e) => e.outcome === 'no pool')).toBe(true);
    expect(eventsNamed('googleSweepDone')).toHaveLength(1);
  });
});

describe('a wall that outlasts the timeout', () => {
  beforeEach(() => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 20;
    config.searchesPerProfile = 1000;
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
  });

  it('rotates to the next profile and reads the query again from page 1, past the pages it had', async () => {
    const isWalledPage = (p: Serp) => isFirstQuery(p) && p.start === 20;
    const made = makeCtx((p) => (isFirstQuery(p) ? freshPage(p) : FILE_RESULT), {
      hasNext: (p) => p.start < 30,
      isWalledAt: (p, profile) => profile === 0 && isWalledPage(p),
      pool: 2,
    });

    const links = await extract(made.ctx);

    const reread = made.visits.filter((v) => v.profile === 1 && isFirstQuery(v));
    expect(reread.map((v) => v.start)).toEqual([0, 10, 20, 30]);
    expect(links).toEqual(expect.arrayContaining(reread.flatMap(freshPage)));
    const walled = made.visits.find(isWalledPage)!;
    expect(eventsNamed('googleWallRotated')).toEqual([
      { profile: made.profileNames[0], ...queryOf(walled), page: 3 },
    ]);
    expect(eventsNamed('googleSweepDone')).toHaveLength(1);
  });

  it('stops once every profile in the pool has walled, with no closing report', async () => {
    const made = makeCtx(() => FILE_RESULT, { isWalledAt: () => true, pool: 2 });

    await extract(made.ctx);

    expect(made.events.filter((e) => e === 'rotate')).toHaveLength(config.searchProfileDirs.length);
    expect(eventsNamed('googleSweepDone')).toEqual([]);
  });

  it('stops at the wall with a pool of one', async () => {
    const made = makeCtx(() => FILE_RESULT, { blockedOnNav: 2, pool: 1 });

    await extract(made.ctx);

    expect(made.navigations).toHaveLength(2);
    expect(eventsNamed('googleWallRotated')).toEqual([]);
    expect(eventsNamed('googleSweepDone')).toEqual([]);
  });
});

describe('the page log', () => {
  it('names the search profile each page and link was read on', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    config.searchesPerProfile = 1000;
    const made = makeCtx((p, profile) => (profile === 0 ? [] : freshPage(p)), {
      hasNext: () => false,
      pool: 2,
    });

    await extract(made.ctx);

    const pages = eventsNamed('googlePage');
    expect(pages.map((e) => e.profile)).toEqual(
      made.visits.map((v) => made.profileNames[v.profile]),
    );
    const links = eventsNamed('googleLink');
    expect(links.length).toBeGreaterThan(0);
    expect(new Set(links.map((e) => e.profile))).toEqual(new Set([made.profileNames[1]]));
  });
});
