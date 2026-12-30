import { describe, it, expect, beforeEach, vi } from 'vitest';

// forEachPageParallel drives a real browser, so the launch and every CDP
// domain it touches are stubbed; only its queue and teardown are under test.
const closed: string[] = [];
const failPageEnableFor = new Set<string>();
const failNavigateFor = new Set<string>();
const navigateDelayMs = new Map<string, number>();
/** What each URL serves, as the bot verdict's probe reads it; a posting by default. */
const served = new Map<string, { text: string; title: string; status: number }>();
const loads: string[] = [];
let nextTargetId = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function makePageClient(targetId: string) {
  let current = '';
  return {
    Page: {
      enable: async () => {
        if (failPageEnableFor.has(targetId)) throw new Error(`Page.enable failed on ${targetId}`);
      },
      navigate: async ({ url }: { url: string }) => {
        current = url;
        loads.push(url);
        await sleep(navigateDelayMs.get(targetId) ?? 0);
        // What a tab whose renderer went away answers; the pool reads it as a
        // tab it cannot keep using.
        if (failNavigateFor.has(targetId)) throw new Error('Target closed');
        return {};
      },
      loadEventFired: async () => ({}),
      // Forces evaluateIsolated onto its main-world fallback.
      getFrameTree: async () => {
        throw new Error('no isolated world in the stub');
      },
    },
    Network: { enable: async () => ({}) },
    Runtime: {
      evaluate: async ({ expression }: { expression: string }) => {
        if (expression.includes('headJsonLd')) return { result: { value: '<html/>' } };
        if (expression.includes('collectPageSignals')) {
          const page = served.get(current) ?? { text: 'job text', title: 'T', status: 200 };
          return { result: { value: { ...page, url: current } } };
        }
        if (expression.includes('resolvedUrl: window.location.href')) {
          return {
            result: { value: { title: 'T', date: '', resolvedUrl: 'https://example.com/landed' } },
          };
        }
        return { result: { value: { text: 'job text' } } };
      },
    },
    on: () => {},
    removeListener: () => {},
    close: async () => {},
  };
}

vi.mock('chrome-remote-interface', () => {
  const BROWSER_PATH = '/devtools/browser/B1';
  const CDP = (opts: { target?: string }) =>
    Promise.resolve(
      opts.target && opts.target !== BROWSER_PATH
        ? makePageClient(opts.target)
        : {
            Target: {
              createTarget: async () => ({ targetId: `T${++nextTargetId}` }),
            },
            close: async () => {},
          },
    );
  // connectCdp fetches the protocol description once; these fake clients ignore it.
  CDP.Protocol = () => Promise.resolve({ domains: [] });
  CDP.Version = async () => ({ webSocketDebuggerUrl: `ws://127.0.0.1${BROWSER_PATH}` });
  CDP.New = vi.fn().mockResolvedValue({ id: 'fallback' });
  CDP.List = vi.fn().mockResolvedValue([]);
  CDP.Close = vi.fn(({ id }: { id: string }) => {
    closed.push(id);
    return Promise.resolve();
  });
  return { default: CDP };
});

vi.mock('#src/sidecar.js', () => ({
  launchBrowser: vi.fn().mockResolvedValue({ host: '127.0.0.1', port: 9222 }),
  closeBrowser: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('#src/stealth.js', () => ({ installStealth: vi.fn().mockResolvedValue(undefined) }));
const { revealChallengeTab } = vi.hoisted(() => ({
  revealChallengeTab: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('#src/anti-bot/challenge.js', () => ({
  handleBotChallenge: vi.fn().mockResolvedValue(true),
  revealChallengeTab,
  alertUserToChallenge: vi.fn().mockResolvedValue(undefined),
  solveChallengeWidget: vi.fn().mockResolvedValue(false),
}));

import { forEachPageParallel } from '#src/detail-pool.js';

const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/job/${i}`);

// humanInput off and skipNetworkIdle on: the stub emits no CDP network events,
// so the idle wait would only burn its stall timeout.
const QUIET = { humanInput: false, skipDetailNetworkIdle: true };
const run = (list: string[], workers: number, cb: (url: string) => Promise<void>): Promise<void> =>
  forEachPageParallel(list, { workers, waitMs: 10, profile: QUIET }, cb);

beforeEach(() => {
  closed.length = 0;
  failPageEnableFor.clear();
  failNavigateFor.clear();
  navigateDelayMs.clear();
  served.clear();
  loads.length = 0;
  revealChallengeTab.mockClear();
  nextTargetId = 0;
});

describe('forEachPageParallel teardown', () => {
  it('keeps the pool running when one posting’s callback throws', async () => {
    const seen: string[] = [];
    const list = urls(3);

    await run(list, 1, async (url) => {
      seen.push(url);
      // The reported failure: the API 400s on one posting's facts.
      if (url === list[0]) throw new Error('PostingWatch API POST /api/jobs → 400');
    });

    expect(seen).toEqual(list);
    expect(closed).toHaveLength(1);
  });

  it('closes every tab before it settles when a worker dies mid-run', async () => {
    const list = urls(8);
    // T1 is slow, so it is provably still navigating when T2 dies at setup.
    navigateDelayMs.set('T1', 40);
    failPageEnableFor.add('T2');

    await expect(run(list, 2, async () => {})).rejects.toThrow('Page.enable failed on T2');

    // The bug: Promise.all rejected on T2 and left T1 navigating on an open
    // tab, which is the run hanging with a tab stuck loading.
    expect(closed.sort()).toEqual(['T1', 'T2']);
  });

  it('opens a fresh tab and drains the queue after one is dropped', async () => {
    const seen: string[] = [];
    const list = urls(3);
    failNavigateFor.add('T1');

    // One worker, so the postings behind the dropped tab have nobody else to
    // pick them up — they used to be abandoned with the run reported clean.
    await run(list, 1, async (url) => {
      seen.push(url);
    });

    expect(seen).toEqual(list);
    expect(closed.sort()).toEqual(['T1', 'T2']);
  });
});

describe('forEachPageParallel on a tab that never got its page', () => {
  it('leaves the posting for the next fetch, naming the tab and not the site', async () => {
    failNavigateFor.add('T1');
    const reasons: Array<string | undefined> = [];

    await forEachPageParallel(
      urls(1),
      { workers: 1, waitMs: 10, profile: QUIET },
      async (_url, _text, meta) => {
        reasons.push(meta.retryReason);
      },
    );

    expect(reasons).toEqual(['tab died']);
  });
});

describe('forEachPageParallel on a bot wall', () => {
  const BLOCKED = 'https://example.com/job/blocked';
  const CHALLENGED = 'https://example.com/job/challenged';

  it('retries a challenge, loads a block once, and fronts only the challenge', async () => {
    // The shapes the PostingWatch browser was served on 2026-09-29.
    served.set(BLOCKED, {
      title: 'Attention Required! | Cloudflare',
      status: 403,
      text: 'Sorry, you have been blocked\nCloudflare Ray ID: a42b5e98 • Performance & security by Cloudflare',
    });
    served.set(CHALLENGED, {
      title: 'Just a moment...',
      status: 403,
      text: 'Verify you are human by completing the action below.',
    });
    const walls = new Map<string, string | undefined>();

    await forEachPageParallel(
      [BLOCKED, CHALLENGED],
      {
        workers: 1,
        waitMs: 10,
        profile: { ...QUIET, clearSessionBeforeFetch: false, detailFetchRetries: 2 },
      },
      async (url, _text, meta) => {
        walls.set(url, meta.botWall);
      },
    );

    expect(walls).toEqual(
      new Map([
        [BLOCKED, 'block'],
        [CHALLENGED, 'challenge'],
      ]),
    );
    // A block answers a second load the same way; a challenge may lift by then.
    expect(loads.filter((u) => u === BLOCKED)).toHaveLength(1);
    expect(loads.filter((u) => u === CHALLENGED)).toHaveLength(3);
    expect(revealChallengeTab).toHaveBeenCalledTimes(3);
  });
});
