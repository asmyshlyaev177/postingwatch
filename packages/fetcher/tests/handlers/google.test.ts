import { describe, it, expect, vi, afterEach } from 'vitest';

// The sweep registers the ATS boards it finds with the API; unit tests have none.
const registered: Array<{ provider: string; token: string }> = [];
vi.mock('#src/client.js', () => ({
  registerBoards: vi.fn(async (boards: Array<{ provider: string; token: string }>) => {
    registered.push(...boards);
    return { added: boards.length };
  }),
}));
import fs from 'node:fs';
import path from 'node:path';
import { googleHandler, buildBoardSearchUrl, extractResultLinks } from '#src/handlers/google.js';
import type { ExtractContext } from '#src/handlers/types.js';
import { config } from '@postingwatch/core/config';
import { LIST_SOURCE, interactiveExtractOf } from '#src/handlers/types.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

describe('buildBoardSearchUrl', () => {
  const now = Date.parse('2026-07-02T12:00:00Z');

  // The titles come from the settings file in use, so the expectation is built from them.
  const quoted = () => config.googleSearchKeywords.map((k) => `"${k}"`);

  it('builds a single-board query with after:<today − MAX_AGE_DAYS>', () => {
    const q = new URL(buildBoardSearchUrl('lever.co', 3, 0, now)).searchParams.get('q')!;
    expect(config.googleSearchKeywords.length).toBeGreaterThan(1);
    expect(q).toBe(`site:lever.co (${quoted().join(' OR ')}) after:2026-06-29`);
  });

  it('requires every keyword when the match is "all"', () => {
    const before = config.googleSearchMatch;
    config.googleSearchMatch = 'all';
    try {
      const q = new URL(buildBoardSearchUrl('lever.co', 3, 0, now)).searchParams.get('q')!;
      expect(q).toBe(`site:lever.co ${quoted().join(' ')} after:2026-06-29`);
    } finally {
      config.googleSearchMatch = before;
    }
  });

  it('shifts the after date with the age window', () => {
    const q = new URL(buildBoardSearchUrl('lever.co', 1, 0, now)).searchParams.get('q')!;
    expect(q).toContain('after:2026-07-01');
  });

  it('adds &start for deeper pages, omits it for page 1', () => {
    expect(
      new URL(buildBoardSearchUrl('lever.co', 3, 0, now)).searchParams.get('start'),
    ).toBeNull();
    expect(new URL(buildBoardSearchUrl('lever.co', 3, 10, now)).searchParams.get('start')).toBe(
      '10',
    );
  });

  it('targets google.com/search so getHandler resolves this handler', () => {
    expect(buildBoardSearchUrl('lever.co', 3, 0, now)).toMatch(
      /^https:\/\/www\.google\.com\/search\?/,
    );
  });
});

describe('extractResultLinks', () => {
  const links = extractResultLinks(fixture('google-list.html'));

  it('extracts the organic ATS result links', () => {
    expect(links).toContain(
      'https://jobs.ashbyhq.com/pine-otter/64da367c-62ff-4f1e-b943-6bf4f53c665b',
    );
    expect(links).toContain(
      'https://willow-atlas.teamtailor.com/jobs/77685743-frontend-developer-react-middle',
    );
    expect(links).toContain(
      'https://topaz-marsh.co/jobs/senior-frontend-shopify-engineer-2c37d8c86f65',
    );
  });

  it('unwraps /url?q= redirect links', () => {
    expect(links).toContain('https://jobs.lever.co/acme/48179615-99982006-uuid');
  });

  it('strips #:~:text fragments and deduplicates', () => {
    expect(new Set(links).size).toBe(links.length);
    expect(links.every((u) => !u.includes('#'))).toBe(true);
    expect(links.filter((u) => u.startsWith('https://jobs.ashbyhq.com/pine-otter/')).length).toBe(
      1,
    );
  });

  it('excludes google chrome, gstatic, youtube, and bare-domain links', () => {
    expect(links.some((u) => /google\.|gstatic|youtube/.test(u))).toBe(false);
    expect(links).not.toContain('https://www.linkedin.com/');
  });
});

describe('googleHandler config', () => {
  it('runs on the search browser, per-domain details, one worker', () => {
    expect(googleHandler.useSearchBrowser).toBe(true);
    expect(googleHandler.perDomainDetailFetch).toBe(true);
    expect(googleHandler.skipTextBlockCheck).toBe(true);
    expect(googleHandler.maxFetchWorkers).toBe(1);
    // interactiveExtract drives the search sweep — parseListPageLinks would override it.
    expect(googleHandler.listSource?.kind).toBe(LIST_SOURCE.interactive);
    expect(googleHandler.parseListPageLinks).toBeUndefined();
  });
});

// Fake ExtractContext that records navigations and returns canned SERP anchors
// keyed by the board+page the handler navigated to.
function makeCtx(
  serp: (board: string, start: string | null) => string[],
  opts: {
    blockedOnNav?: number;
    clearWallAfterChecks?: number;
    /** Absent mirrors a non-auto mode, where the hook clicks nothing. */
    solver?: 'clears' | 'clicks';
  } = {},
): {
  ctx: ExtractContext;
  navigations: Array<{ board: string; start: string | null }>;
  alerts: string[];
  sound: string[];
  solveCalls: () => number;
} {
  const navigations: Array<{ board: string; start: string | null }> = [];
  const alerts: string[] = [];
  // 'on'/'off' as withSoundOn opens and closes, 'alert' for an alert sent meanwhile.
  const sound: string[] = [];
  let solveCalls = 0;
  let solverCleared = false;
  let current = { board: '', start: null as string | null };
  // How many times the /sorry bot-wall check has fired; used to simulate a human
  // solving the challenge after `clearWallAfterChecks` polls.
  let wallChecks = 0;
  const evaluate = async (expr: string): Promise<unknown> => {
    if (expr.includes('location.assign')) {
      const url = new URL(expr.match(/location\.assign\((".*?")\)/)![1].slice(1, -1));
      const q = url.searchParams.get('q') ?? '';
      current = { board: q.match(/site:(\S+)/)![1], start: url.searchParams.get('start') };
      navigations.push(current);
      return undefined;
    }
    if (expr.includes('unusual traffic')) {
      const walled = opts.blockedOnNav != null && navigations.length >= opts.blockedOnNav;
      if (!walled || solverCleared) return false;
      wallChecks++;
      // Once past the clear threshold the wall reports itself solved.
      if (opts.clearWallAfterChecks != null && wallChecks > opts.clearWallAfterChecks) return false;
      return true;
    }
    return serp(current.board, current.start);
  };
  const ctx = {
    evaluate,
    sleep: async () => {},
    waitMs: 0,
    waitFor: async () => true,
    humanScroll: async () => {},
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
    // Simulate Google's "Next" pagination link: advance the current query by one
    // page (start += 10) and record the navigation, mirroring a real click.
    humanClick: async (selector: string) => {
      if (selector !== '#pnnext') return false;
      const nextStart = current.start ? String(Number(current.start) + 10) : '10';
      current = { board: current.board, start: nextStart };
      navigations.push(current);
      return true;
    },
  } as unknown as ExtractContext;
  return { ctx, navigations, alerts, sound, solveCalls: () => solveCalls };
}

describe('googleHandler.interactiveExtract', () => {
  it('aggregates links across boards and stops paging a board with no results', async () => {
    // Self-hosted, so the links survive: an ATS URL is handed to the registry.
    const { ctx, navigations } = makeCtx((board, start) => {
      if (board === 'lever.co' && start === null)
        return [
          'https://acme.com/careers/aaa',
          'https://acme.com/careers/aaa#:~:text=x', // dup fragment
          'https://www.google.com/preferences', // chrome, dropped
        ];
      if (board === 'lever.co' && start === '10') return ['https://acme.com/careers/bbb'];
      return []; // every other board: empty page 1 → skip deeper pages
    });

    const links = await interactiveExtractOf(googleHandler)!(ctx);

    expect(links).toEqual(['https://acme.com/careers/aaa', 'https://acme.com/careers/bbb']);
    // lever paged past page 1 (had results); every other board fetched once only.
    const leverNavs = navigations.filter((n) => n.board === 'lever.co');
    expect(leverNavs.length).toBeGreaterThanOrEqual(2);
    expect(navigations.filter((n) => n.board !== 'lever.co').every((n) => n.start === null)).toBe(
      true,
    );
  });

  // These vendors cannot enumerate their own customers, so a result naming a
  // board we don't hold is the only route to that employer's other postings.
  // The link itself still goes through — the scraper's dedup settles the overlap.
  it('registers the board behind an ATS result and still returns the link', async () => {
    registered.length = 0;
    const urls = [
      'https://jobs.lever.co/acme/aaa',
      'https://job-boards.greenhouse.io/beta/jobs/99',
      // No account in the path, so no board to register.
      'https://jobs.workable.com/view/abc/senior-engineer',
      'https://acme.com/careers/self-hosted',
    ];
    const { ctx } = makeCtx((board) => (board === 'lever.co' ? urls : []));

    expect(await interactiveExtractOf(googleHandler)!(ctx)).toEqual(urls);
    expect(registered).toEqual([
      { provider: 'lever', token: 'acme' },
      { provider: 'greenhouse', token: 'beta' },
    ]);
  });

  it('bails out with partial links when a /sorry wall is not solved in time', async () => {
    const restore = { mode: config.botBypass.mode, timeout: config.botBypass.manualTimeoutMs };
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 20; // don't wait the real 60s in tests
    try {
      const { ctx, navigations } = makeCtx(
        (board) => (board === 'lever.co' ? ['https://acme.com/careers/aaa'] : []),
        { blockedOnNav: 2 }, // wall never clears
      );

      const links = await interactiveExtractOf(googleHandler)!(ctx);

      // Links gathered before the wall are still returned, not discarded.
      expect(links).toEqual(['https://acme.com/careers/aaa']);
      // Stops at the walled query — no boards past the wall are hit.
      expect(navigations).toHaveLength(2);
    } finally {
      config.botBypass.mode = restore.mode;
      config.botBypass.manualTimeoutMs = restore.timeout;
    }
  });

  it('rotates the search profile every N boards, but never after the last board', async () => {
    const restore = config.searchesPerProfile;
    // Fixed threshold: nextRotationThreshold → [min(3,3), 3] = 3, deterministic.
    config.searchesPerProfile = 3;
    try {
      const { ctx, navigations } = makeCtx(() => []); // every board empty: one nav each
      let rotateCalls = 0;
      ctx.rotateSearchProfile = async () => {
        rotateCalls++;
      };

      await interactiveExtractOf(googleHandler)!(ctx);

      // One navigation per board (empty page 1 → no pagination), so navigations
      // count === the number of boards swept.
      const boards = navigations.length;
      // Rotate fires after boards 3, 6, … but the final board never triggers one.
      const expected = Math.floor((boards - 1) / 3);
      expect(rotateCalls).toBe(expected);
      expect(rotateCalls).toBeGreaterThan(0);
    } finally {
      config.searchesPerProfile = restore;
    }
  });

  it('resolves /goto wrappers to their redirect target', async () => {
    // Google's SERP anchors carry an encrypted /goto?url=<blob>; only the 302
    // Location has the real URL, so the sweep is empty without this.
    const requested: string[] = [];
    const targets: Record<string, string> = {
      'https://www.google.com/goto?url=AAA': 'https://acme.com/careers/aaa',
      'https://www.google.com/goto?url=BBB': 'https://acme.com/careers/bbb',
      'https://www.google.com/goto?url=CCC': 'https://www.google.com/', // chrome, still dropped
    };
    vi.stubGlobal('fetch', async (url: string) => {
      requested.push(url);
      return { headers: { get: () => targets[url] ?? null } } as unknown as Response;
    });
    try {
      const { ctx } = makeCtx((board) =>
        board === 'lever.co'
          ? [
              'https://www.google.com/goto?url=AAA',
              'https://www.google.com/goto?url=AAA', // duplicate wrapper: one request
              'https://www.google.com/goto?url=BBB',
              'https://www.google.com/goto?url=CCC',
              'https://www.google.com/goto?url=DDD', // no Location: dropped
            ]
          : [],
      );

      const links = await interactiveExtractOf(googleHandler)!(ctx);

      expect(links).toEqual(['https://acme.com/careers/aaa', 'https://acme.com/careers/bbb']);
      // Resolved wrappers are cached for the sweep: page 2 repeats them for free.
      expect(requested.filter((u) => u.endsWith('AAA'))).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not rotate when no profile pool is configured (rotateSearchProfile absent)', async () => {
    // makeCtx never sets rotateSearchProfile — mirrors a single-profile setup.
    const { ctx } = makeCtx((board) =>
      board === 'lever.co' ? ['https://acme.com/careers/x1'] : [],
    );
    // Must complete the whole sweep without throwing on the missing optional hook.
    const links = await interactiveExtractOf(googleHandler)!(ctx);
    expect(links).toEqual(['https://acme.com/careers/x1']);
  });

  it('resumes the sweep after a /sorry wall is solved manually', async () => {
    const restore = { mode: config.botBypass.mode, timeout: config.botBypass.manualTimeoutMs };
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 5000;
    try {
      const { ctx, navigations } = makeCtx(
        (board, start) => {
          if (board !== 'lever.co') return [];
          return start === '10'
            ? ['https://acme.com/careers/bbb'] // the walled page, sampled after the solve
            : ['https://acme.com/careers/aaa'];
        },
        // Wall appears on lever page 2 (nav #2) and clears after the first poll.
        { blockedOnNav: 2, clearWallAfterChecks: 1 },
      );

      const links = await interactiveExtractOf(googleHandler)!(ctx);

      // 'bbb' only comes from the walled page — its presence proves the sweep
      // resumed and re-sampled that query after the wall cleared.
      expect(links).toEqual(['https://acme.com/careers/aaa', 'https://acme.com/careers/bbb']);
      // The walled query is navigated twice: once when it walled, once on resume.
      expect(navigations.filter((n) => n.board === 'lever.co' && n.start === '10')).toHaveLength(2);
    } finally {
      config.botBypass.mode = restore.mode;
      config.botBypass.manualTimeoutMs = restore.timeout;
    }
  });
});

describe('googleHandler bot wall in auto mode', () => {
  const restore = { mode: config.botBypass.mode, timeout: config.botBypass.manualTimeoutMs };
  afterEach(() => {
    config.botBypass.mode = restore.mode;
    config.botBypass.manualTimeoutMs = restore.timeout;
  });

  const walledSerp = (board: string, start: string | null) => {
    if (board !== 'lever.co') return [];
    return start === '10' ? ['https://acme.com/careers/bbb'] : ['https://acme.com/careers/aaa'];
  };

  it('resumes the sweep on a solver-cleared wall without waking anyone', async () => {
    config.botBypass.mode = 'auto';
    config.botBypass.manualTimeoutMs = 5000;
    const { ctx, alerts, solveCalls } = makeCtx(walledSerp, {
      blockedOnNav: 2,
      solver: 'clears',
    });

    const links = await interactiveExtractOf(googleHandler)!(ctx);

    expect(solveCalls()).toBe(1);
    // 'bbb' only comes from the walled query, so it proves the sweep resumed.
    expect(links).toEqual(['https://acme.com/careers/aaa', 'https://acme.com/careers/bbb']);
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

    const links = await interactiveExtractOf(googleHandler)!(ctx);

    expect(solveCalls()).toBe(1);
    expect(alerts).toHaveLength(1);
    // The solve and the user's wait both run with the browser's sound on.
    expect(sound).toEqual(['on', 'alert', 'off']);
    expect(links).toEqual(['https://acme.com/careers/aaa', 'https://acme.com/careers/bbb']);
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

    const links = await interactiveExtractOf(googleHandler)!(ctx);

    expect(alerts).toEqual([]);
    expect(links).toEqual(['https://acme.com/careers/aaa', 'https://acme.com/careers/bbb']);
  });

  it('never clicks in manual mode', async () => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 5000;
    // No `solver`, so the hook returns false exactly as it does outside auto.
    const { ctx, alerts } = makeCtx(walledSerp, { blockedOnNav: 2, clearWallAfterChecks: 1 });

    await interactiveExtractOf(googleHandler)!(ctx);

    expect(alerts).toHaveLength(1);
  });
});
