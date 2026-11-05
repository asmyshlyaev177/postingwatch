import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type {
  JobDetail,
  JobFacts,
  PlacesRequest,
  PlaceVerdicts,
  SubmitResult,
} from '@postingwatch/api/contract';
import type { CheckOutcome } from '@postingwatch/core/extension-bridge';
import { DEFAULT_API_URL } from '#src/scripts/shared.js';
import type {
  CheckMessage,
  JobMessage,
  JobReply,
  PlacesMessage,
  PlacesReply,
  SentKeysMessage,
  SentKeysReply,
} from '#src/scripts/shared.js';

// The real service worker, run against a fake Chrome, a fake IndexedDB and a fake PostingWatch API.

type Message = JobMessage | PlacesMessage | SentKeysMessage | CheckMessage;
type Reply = JobReply | PlacesReply | SentKeysReply | CheckOutcome | boolean;
/** The part of Chrome's MessageSender the worker reads. */
type Sender = { origin?: string; url?: string; tab?: { id: number } };
type Listener = (message: Message, sender: Sender, reply: (reply: Reply) => void) => boolean;
type AlarmListener = (alarm: { name: string }) => void;
type Tab = { id: number; url: string; active: boolean };

function posting(id: string): JobFacts {
  return {
    url: `https://www.linkedin.com/jobs/view/${id}/`,
    site: 'www.linkedin.com',
    title: `Posting ${id}`,
    text: 'Senior React engineer, remote',
  };
}

const P1 = posting('1');
const P2 = posting('2');
const P3 = posting('3');
// Pinned here, not imported, so a change to the worker's constants fails these tests.
const SETTLE_MS = 6_000;
const KEEP_SENT_MS = 30 * 24 * 60 * 60 * 1000;
const KEEP_KEYS_MS = 3 * 24 * 60 * 60 * 1000;
const POLL_ALARM = 'poll';
const QUEUED: SubmitResult = { status: 'queued', id: 1, ghost: { verdict: 'clear', signals: [] } };
const KNOWN: SubmitResult = {
  status: 'known',
  id: 1,
  ghost: { verdict: 'clear', signals: [] },
  jobStatus: 'passed',
};

/** One chrome.storage area, handing out copies as Chrome does. */
function fakeStorageArea() {
  const items: Record<string, unknown> = {};
  return {
    items,
    area: {
      get: async (key: string) => ({ [key]: structuredClone(items[key]) }),
      set: async (changes: Record<string, unknown>) => {
        Object.assign(items, structuredClone(changes));
      },
    },
  };
}

/** Storage, alarms and the badge outlive a worker Chrome stops; its listeners do not. */
function fakeChrome() {
  const session = fakeStorageArea();
  const local = fakeStorageArea();
  let badge = '';
  let onMessage: Listener | undefined;
  let onAlarm: AlarmListener | undefined;
  let onTabRemoved: ((tabId: number) => void) | undefined;
  const created: Tab[] = [];
  const removed: number[] = [];
  let nextTabId = 100;
  const ask = <T extends Reply>(message: Message, sender: Sender = {}) =>
    new Promise<T>((reply) => onMessage!(message, sender, reply as (reply: Reply) => void));
  const chrome = {
    runtime: {
      onMessage: {
        addListener: (listener: Listener) => {
          onMessage = listener;
        },
      },
    },
    storage: { local: local.area, session: session.area },
    action: {
      setBadgeText: async ({ text }: { text: string }) => {
        badge = text;
      },
    },
    tabs: {
      create: async ({ url, active }: { url: string; active: boolean }) => {
        const tab = { id: nextTabId++, url, active };
        created.push(tab);
        return tab;
      },
      // Chrome rejects a tab id it no longer has.
      get: async (tabId: number) => {
        const tab = created.find((t) => t.id === tabId && !removed.includes(t.id));
        if (!tab) throw new Error(`No tab with id: ${tabId}.`);
        return { ...tab };
      },
      remove: async (tabId: number) => {
        removed.push(tabId);
      },
      onRemoved: {
        addListener: (listener: (tabId: number) => void) => {
          onTabRemoved = listener;
        },
      },
    },
    alarms: {
      create: () => {},
      onAlarm: {
        addListener: (listener: AlarmListener) => {
          onAlarm = listener;
        },
      },
    },
  };
  return {
    chrome,
    session: session.items,
    local: local.items,
    badge: () => badge,
    /** The tabs the worker opened, and the ids of those it closed. */
    created,
    removed,
    /** What the content script does with the posting open on the page. */
    send: (facts: JobFacts, cardKey?: string) => ask<JobReply>({ type: 'job', facts, cardKey }),
    /** The same, from the content script in one tab. */
    sendFrom: (tabId: number, facts: JobFacts) =>
      ask<JobReply>(
        { type: 'job', facts },
        { origin: 'https://www.linkedin.com', tab: { id: tabId } },
      ),
    /** A message from the bridge script, or from a LinkedIn page, as this sender. */
    ask,
    /** The user closing a tab. */
    closeTab: (tabId: number) => onTabRemoved!(tabId),
    /** The user switching to a tab. */
    activate: (tabId: number) => {
      for (const tab of created) tab.active = tab.id === tabId;
    },
    /** What the content script asks of the places its cards show. */
    judge: (request: PlacesRequest) =>
      new Promise<PlacesReply>((reply) =>
        onMessage!({ type: 'places', ...request }, {}, reply as (reply: Reply) => void),
      ),
    /** What the content script asks of its cards' keys. */
    lookUp: (keys: string[]) =>
      new Promise<SentKeysReply>((reply) =>
        onMessage!({ type: 'sent-keys', keys }, {}, reply as (reply: Reply) => void),
      ),
    /** Chrome firing the worker's minute alarm, which also starts a stopped worker. */
    poll: () => onAlarm!({ name: POLL_ALARM }),
  };
}

/** Each POST /api/jobs and /api/places waits for the test to answer it, oldest first. */
function fakeApi() {
  const requests: string[] = [];
  const posted: string[] = [];
  const judged: unknown[] = [];
  const held: { resolve: (res: Response) => void; reject: (err: Error) => void }[] = [];
  // The rows GET /api/jobs/:id answers with; an Error is an API that cannot be reached.
  const jobs = new Map<number, Partial<JobDetail> | Error>();
  const next = () => {
    const request = held.shift();
    if (!request) throw new Error('no send is waiting for an answer');
    return request;
  };
  return {
    requests,
    /** A job on record, by id and stored URL: a passed row with that one address, unless told otherwise. */
    hold: (id: number, url: string | Error, row: Partial<JobDetail> = {}) =>
      jobs.set(id, url instanceof Error ? url : { id, status: 'passed', url, urls: [url], ...row }),
    /** The URL of each posting POSTed, in order. */
    posted,
    fetch: (input: string, init?: RequestInit): Promise<Response> => {
      const method = init?.method ?? 'GET';
      const { pathname } = new URL(input);
      requests.push(`${method} ${pathname}`);
      if (method === 'POST' && pathname === '/api/jobs') {
        posted.push((JSON.parse(String(init?.body)) as JobFacts).url);
        return new Promise((resolve, reject) => held.push({ resolve, reject }));
      }
      if (method === 'POST' && pathname === '/api/places') {
        judged.push(JSON.parse(String(init?.body)));
        return new Promise((resolve, reject) => held.push({ resolve, reject }));
      }
      const jobId = /^\/api\/jobs\/(\d+)$/.exec(pathname)?.[1];
      if (method === 'GET' && jobId) {
        const row = jobs.get(Number(jobId));
        if (row instanceof Error) return Promise.reject(row);
        if (row === undefined) return Promise.resolve(Response.json({}, { status: 404 }));
        return Promise.resolve(Response.json(row));
      }
      return Promise.resolve(Response.json({}));
    },
    /** The body of each POST /api/places, in order. */
    judged,
    answerPlaces: (verdicts: PlaceVerdicts[]) => next().resolve(Response.json({ verdicts })),
    /** An API started before the route existed. */
    lackRoute: () => next().resolve(new Response('Cannot POST /api/places', { status: 404 })),
    answer: (result: SubmitResult = QUEUED) =>
      next().resolve(Response.json(result, { status: 202 })),
    refuse: () => next().resolve(new Response('title: expected string', { status: 400 })),
    fail: () => next().reject(new TypeError('fetch failed')),
  };
}

let browser: ReturnType<typeof fakeChrome>;
let api: ReturnType<typeof fakeApi>;

// fake-indexeddb steps each request on setImmediate, which a fake clock standing still never
// runs; left real, a few dozen turns of it drain any chain of requests the worker makes.
const IDB_TURNS = 50;

/** Lets the worker's storage, IndexedDB and fetch calls finish, the clock standing still. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < IDB_TURNS; turn++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Chrome starts the worker, or starts it again after stopping it idle, its timers gone with it. */
async function startWorker(): Promise<void> {
  vi.clearAllTimers();
  vi.resetModules();
  await import('#src/scripts/service-worker.js');
  await settle();
}

async function sendAnswered(
  facts: JobFacts,
  result: SubmitResult = QUEUED,
  cardKey?: string,
): Promise<JobReply> {
  const reply = browser.send(facts, cardKey);
  await settle();
  api.answer(result);
  await settle();
  return reply;
}

async function sendFailed(
  facts: JobFacts,
  failure: 'fail' | 'refuse',
  cardKey?: string,
): Promise<JobReply> {
  const reply = browser.send(facts, cardKey);
  await settle();
  api[failure]();
  await settle();
  return reply;
}

const sentUrls = () => Object.keys((browser.local.sentPostings ?? {}) as object);

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  browser = fakeChrome();
  api = fakeApi();
  vi.stubGlobal('chrome', browser.chrome);
  vi.stubGlobal('fetch', api.fetch);
  // One browser profile per test; it outlives the worker's restarts within it.
  vi.stubGlobal('indexedDB', new IDBFactory());
  await startWorker();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the toolbar badge', () => {
  it('counts a posting the moment a page hands it over, before the API answers', async () => {
    const reply = browser.send(P1);
    await settle();
    expect(browser.badge()).toBe('1');

    api.answer();
    await settle();
    expect(await reply).toMatchObject({ ok: true, status: 'queued' });
    expect(browser.badge()).toBe('1');
  });

  it('drops sent postings once the quiet period passes, a posting inside it holding the count', async () => {
    await sendAnswered(P1);
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1_000);
    expect(browser.badge()).toBe('1');

    await sendAnswered(P2);
    expect(browser.badge()).toBe('2');
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
    expect(browser.badge()).toBe('2');
    await vi.advanceTimersByTimeAsync(1);
    expect(browser.badge()).toBe('');
  });

  it('keeps a posting the API never got counted, "!" on the badge until a send succeeds', async () => {
    expect(await sendFailed(P1, 'fail')).toEqual({ ok: false });
    expect(browser.badge()).toBe('!');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('!');

    // The page resends a failed posting it still shows: still one posting.
    const resent = browser.send(P1);
    await settle();
    api.answer();
    await settle();
    expect(await resent).toMatchObject({ ok: true, status: 'queued' });
    expect(browser.badge()).toBe('1');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('');
  });

  it('lets a posting the API refused leave the count, "!" holding until a send succeeds', async () => {
    expect(await sendFailed(P1, 'refuse')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('!');

    await sendAnswered(P2);
    expect(browser.badge()).toBe('1');
    // A refused body is never sent again.
    expect(api.posted).toEqual([P1.url, P2.url]);
  });

  it('keeps unsent postings, their facts and the tally across a restart of the service worker', async () => {
    await sendAnswered(P1);
    await sendFailed(P2, 'fail');
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    await startWorker();
    expect(browser.badge()).toBe('!');
    await sendAnswered(P3);
    expect(browser.badge()).toBe('2');
    // The restarted worker sends P2 from the facts the stopped one saved.
    expect(api.posted).toEqual([P1.url, P2.url, P3.url, P2.url]);
    api.answer();
    await settle();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('');
    expect(browser.session.stats).toMatchObject({ sent: 3, queued: 3, lastError: null });
  });

  it('asks the API only to take the posting, never how far classifying got', async () => {
    await sendAnswered(P1);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(api.requests).toEqual(['GET /api/settings', 'POST /api/jobs']);
  });
});

// The page sends only the posting it shows, so one it has moved on from is the worker's to send.
describe('sending again what the API never got', () => {
  it('sends a posting the page has left once the API takes another, and the badge empties', async () => {
    expect(await sendFailed(P1, 'fail')).toEqual({ ok: false });
    // The page moves on and never shows P1 again; the API is back for P2.
    await sendAnswered(P2);
    expect(api.posted).toEqual([P1.url, P2.url, P1.url]);

    api.answer();
    await settle();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('');
    expect(browser.session.stats).toMatchObject({ sent: 2, queued: 2, lastError: null });
  });

  it('sends it on the next poll when no page sends anything', async () => {
    await sendFailed(P1, 'fail');
    browser.poll();
    await settle();
    expect(api.posted).toEqual([P1.url, P1.url]);

    api.answer();
    await settle();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('');
  });

  it('stops at the first one the API still does not take, and tries them all on the next poll', async () => {
    await sendFailed(P1, 'fail');
    await sendFailed(P2, 'fail');
    browser.poll();
    await settle();
    api.fail();
    await settle();
    expect(api.posted).toEqual([P1.url, P2.url, P1.url]);
    expect(browser.badge()).toBe('!');

    browser.poll();
    await settle();
    api.answer();
    await settle();
    api.answer();
    await settle();
    expect(api.posted).toEqual([P1.url, P2.url, P1.url, P1.url, P2.url]);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(browser.badge()).toBe('');
  });

  it('never posts one posting twice at once: a page resending it gets the answer on its way', async () => {
    await sendFailed(P1, 'fail');
    browser.poll();
    await settle();
    const resent = browser.send(P1);
    await settle();
    expect(api.posted).toEqual([P1.url, P1.url]);

    api.answer();
    await settle();
    expect(await resent).toMatchObject({ ok: true, status: 'queued' });
    expect(browser.session.stats).toMatchObject({ sent: 1, queued: 1 });
  });
});

describe('the sent record', () => {
  it('holds each posting the API took, new or known, for the cards’ checkmarks', async () => {
    await sendAnswered(P1);
    await sendAnswered(P2, KNOWN);
    expect(sentUrls()).toEqual([P1.url, P2.url]);
  });

  it('leaves out a posting the API refused or never got', async () => {
    await sendFailed(P1, 'refuse');
    await sendFailed(P2, 'fail');
    expect(sentUrls()).toEqual([]);
  });

  it('forgets a posting sent more than 30 days before the latest send', async () => {
    await sendAnswered(P1);
    await vi.advanceTimersByTimeAsync(KEEP_SENT_MS);
    await sendAnswered(P2);
    expect(sentUrls()).toEqual([P1.url, P2.url]);

    await vi.advanceTimersByTimeAsync(1);
    await sendAnswered(P3);
    expect(sentUrls()).toEqual([P2.url, P3.url]);
  });

  it('outlives a restart of the service worker', async () => {
    await sendAnswered(P1);
    await startWorker();
    await sendAnswered(P2);
    expect(sentUrls()).toEqual([P1.url, P2.url]);
  });
});

// The page cannot reach the API itself: CORS lets in extension origins, and a content script's
// requests carry LinkedIn's.
describe('how the places on a page read', () => {
  const ASKED: PlacesRequest = {
    places: ['Ramat Gan', 'Prague'],
    allowedLocations: ['tbilisi', 'georgia'],
    excludedLocations: ['india'],
  };
  const VERDICTS: PlaceVerdicts[] = [
    { place: 'Ramat Gan', allowed: 'not-allowed', excluded: 'not-excluded' },
    { place: 'Prague', allowed: 'not-allowed', excluded: 'not-excluded' },
  ];

  it('asks the API under the lists the page sent, and hands its verdicts back', async () => {
    const reply = browser.judge(ASKED);
    await settle();
    expect(api.judged).toEqual([ASKED]);

    api.answerPlaces(VERDICTS);
    await settle();
    expect(await reply).toEqual({ ok: true, verdicts: VERDICTS });
    // A question about places counts as no posting sent.
    expect(browser.badge()).toBe('');
  });

  it('answers not ok while the API is down or predates the question', async () => {
    const down = browser.judge(ASKED);
    await settle();
    api.fail();
    await settle();
    expect(await down).toEqual({ ok: false });

    const older = browser.judge(ASKED);
    await settle();
    api.lackRoute();
    await settle();
    expect(await older).toEqual({ ok: false });
    // The badge reports sending postings: "!" waits for one that failed.
    expect(browser.badge()).toBe('');
  });
});

describe('the card keys of postings sent', () => {
  const K1 = 'full-stack engineer\nhttps://media.licdn.com/dms/image/v2/ONE/company-logo';
  const K2 = 'senior developer\nhttps://media.licdn.com/dms/image/v2/TWO/company-logo';

  async function sentKeys(...keys: string[]): Promise<SentKeysReply> {
    const reply = browser.lookUp(keys);
    await settle();
    return reply;
  }

  it('holds the key of each card whose posting the API took, new or known', async () => {
    await sendAnswered(P1, QUEUED, K1);
    await sendAnswered(P2, KNOWN, K2);
    expect(await sentKeys(K1, K2, 'never sent')).toEqual({ ok: true, sent: [K1, K2] });
  });

  it('leaves out the key of a posting the API refused or never got', async () => {
    await sendFailed(P1, 'refuse', K1);
    await sendFailed(P2, 'fail', K2);
    expect(await sentKeys(K1, K2)).toEqual({ ok: true, sent: [] });
  });

  it('holds the key of a posting the API never got once a restarted worker sends it', async () => {
    await sendFailed(P1, 'fail', K1);
    await startWorker();
    browser.poll();
    await settle();
    api.answer();
    await settle();
    expect(await sentKeys(K1)).toEqual({ ok: true, sent: [K1] });
  });

  // An open page asks about its keys again when the checkmarks change.
  it('has the key stored by the time the posting is marked sent', async () => {
    const asked: Promise<SentKeysReply>[] = [];
    const { set } = browser.chrome.storage.local;
    browser.chrome.storage.local.set = async (changes: Record<string, unknown>) => {
      if ('sentPostings' in changes) asked.push(browser.lookUp([K1]));
      return set(changes);
    };
    await sendAnswered(P1, QUEUED, K1);
    expect(asked).toHaveLength(1);
    expect(await asked[0]).toEqual({ ok: true, sent: [K1] });
  });

  it('forgets a key 3 days after the last posting sent under it', async () => {
    await sendAnswered(P1, QUEUED, K1);
    await vi.advanceTimersByTimeAsync(KEEP_KEYS_MS / 3);
    // Another card of the same opening, opened and sent anyway.
    await sendAnswered(P2, QUEUED, K1);
    await vi.advanceTimersByTimeAsync(KEEP_KEYS_MS);
    expect(await sentKeys(K1)).toEqual({ ok: true, sent: [K1] });

    await vi.advanceTimersByTimeAsync(1);
    expect(await sentKeys(K1)).toEqual({ ok: true, sent: [] });
  });

  it('drops expired keys from the store on the next send', async () => {
    await sendAnswered(P1, QUEUED, K1);
    await vi.advanceTimersByTimeAsync(KEEP_KEYS_MS + 1);
    await sendAnswered(P2, QUEUED, K2);
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open('postingwatch');
      open.onsuccess = () => resolve(open.result);
    });
    const rows = await new Promise<unknown[]>((resolve) => {
      const all = db.transaction('sentKeys').objectStore('sentKeys').getAllKeys();
      all.onsuccess = () => resolve(all.result);
    });
    expect(rows).toEqual([K2]);
  });

  it('answers not ok when the store cannot be read, and a send still succeeds without it', async () => {
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('IndexedDB is unavailable');
      },
    });
    await startWorker();
    expect(await sendAnswered(P1, QUEUED, K1)).toMatchObject({ ok: true, status: 'queued' });
    expect(sentUrls()).toEqual([P1.url]);
    expect(await sentKeys(K1)).toEqual({ ok: false });
  });
});

// The dashboard's Check New, through the bridge script on its page.
describe('checking a row the dashboard sends', () => {
  // Pinned here, not imported, like SETTLE_MS.
  const CHECK_WAIT_MS = 25_000;
  const DASHBOARD: Sender = {
    origin: new URL(DEFAULT_API_URL).origin,
    url: `${DEFAULT_API_URL}/jobs?tab=sent`,
    tab: { id: 1 },
  };
  const JOB_ID = 42;
  // The fetcher keeps the country subdomain's slug link; the content script reads only the id form.
  const STORED = 'https://uk.linkedin.com/jobs/view/react-dev-at-acme-4487248728';
  const OPENED = 'https://www.linkedin.com/jobs/view/4487248728/';
  const READ = posting('4487248728');
  const answerKnown = (jobStatus: 'dropped' | 'passed', id = JOB_ID): SubmitResult => ({
    status: 'known',
    id,
    ghost: null,
    jobStatus,
  });

  const check = (jobId = JOB_ID, sender = DASHBOARD) =>
    browser.ask<CheckOutcome>({ type: 'check-job', jobId }, sender);
  const isCheckTab = (tabId: number) =>
    browser.ask<boolean>(
      { type: 'is-check-tab' },
      { origin: 'https://www.linkedin.com', tab: { id: tabId } },
    );

  /** The check opened its tab; the content script there reads the posting and the API answers. */
  async function readInCheckTab(result: SubmitResult): Promise<number> {
    const [tab] = browser.created;
    const reply = browser.sendFrom(tab!.id, READ);
    await settle();
    api.answer(result);
    await settle();
    expect(await reply).toMatchObject({ ok: true, status: result.status });
    return tab!.id;
  }

  beforeEach(() => {
    api.hold(JOB_ID, STORED);
  });

  it('opens the LinkedIn posting by its id link in a tab behind, and closes it once the API drops it', async () => {
    const outcome = check();
    await settle();
    expect(browser.created).toEqual([{ id: 100, url: OPENED, active: false }]);

    const tabId = await readInCheckTab(answerKnown('dropped'));
    expect(await outcome).toEqual({ outcome: 'closed' });
    expect(browser.removed).toEqual([tabId]);
    expect(api.posted).toEqual([READ.url]);
  });

  it('keeps the tab of a posting that still passes', async () => {
    const outcome = check();
    await settle();
    await readInCheckTab(answerKnown('passed'));
    expect(await outcome).toEqual({ outcome: 'kept' });
    expect(browser.removed).toEqual([]);
  });

  it('keeps the tab of a posting the API did not have', async () => {
    const outcome = check();
    await settle();
    await readInCheckTab(QUEUED);
    expect(await outcome).toEqual({ outcome: 'kept' });
    expect(browser.removed).toEqual([]);
  });

  // The read merged into another job, so the drop says nothing about the row the dashboard sent.
  it('keeps the tab when the API answers about another job', async () => {
    const outcome = check();
    await settle();
    await readInCheckTab(answerKnown('dropped', JOB_ID + 1));
    expect(await outcome).toEqual({ outcome: 'kept' });
    expect(browser.removed).toEqual([]);
  });

  it('skips a row that no longer passes at its turn, opening nothing', async () => {
    api.hold(JOB_ID, STORED, { status: 'dropped' });
    expect(await check()).toEqual({ outcome: 'skipped' });
    expect(browser.created).toEqual([]);
  });

  it('opens the LinkedIn address among the job’s addresses when its url is another board’s', async () => {
    const board = 'https://boards.greenhouse.io/acme/jobs/123';
    api.hold(JOB_ID, board, { urls: [board, STORED] });
    const outcome = check();
    await settle();
    expect(browser.created).toEqual([{ id: 100, url: OPENED, active: false }]);

    await readInCheckTab(answerKnown('dropped'));
    expect(await outcome).toEqual({ outcome: 'closed' });
  });

  it('keeps the tab the user switched to, though the API dropped its posting', async () => {
    const outcome = check();
    await settle();
    browser.activate(browser.created[0]!.id);
    await readInCheckTab(answerKnown('dropped'));
    expect(await outcome).toEqual({ outcome: 'kept' });
    expect(browser.removed).toEqual([]);
  });

  it('answers kept when Chrome cannot close the tab', async () => {
    browser.chrome.tabs.remove = () => Promise.reject(new Error('Tabs cannot be edited right now'));
    const outcome = check();
    await settle();
    await readInCheckTab(answerKnown('dropped'));
    expect(await outcome).toEqual({ outcome: 'kept' });
  });

  it('answers closed when the wait runs out while Chrome is closing the tab', async () => {
    let release = () => {};
    browser.chrome.tabs.remove = (tabId: number) =>
      new Promise<void>((resolve) => {
        release = () => {
          browser.removed.push(tabId);
          resolve();
        };
      });
    const outcome = check();
    await settle();
    const tabId = await readInCheckTab(answerKnown('dropped'));
    await vi.advanceTimersByTimeAsync(2 * CHECK_WAIT_MS);
    release();
    expect(await outcome).toEqual({ outcome: 'closed' });
    expect(browser.removed).toEqual([tabId]);
  });

  it('leaves the tab open, unread, when no posting comes from it in time', async () => {
    let result: CheckOutcome | undefined;
    void check().then((outcome) => (result = outcome));
    await settle();
    await vi.advanceTimersByTimeAsync(CHECK_WAIT_MS - 1);
    expect(result).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ outcome: 'unread' });
    expect(browser.removed).toEqual([]);
  });

  it('answers unread when the user closes the tab first', async () => {
    const outcome = check();
    await settle();
    browser.closeTab(browser.created[0]!.id);
    expect(await outcome).toEqual({ outcome: 'unread' });
    expect(browser.removed).toEqual([]);
  });

  it('goes on waiting when that tab sends another posting', async () => {
    let result: CheckOutcome | undefined;
    void check().then((outcome) => (result = outcome));
    await settle();
    const other = browser.sendFrom(browser.created[0]!.id, P1);
    await settle();
    api.answer(answerKnown('dropped'));
    await settle();
    await other;
    expect(result).toBeUndefined();

    await readInCheckTab(answerKnown('dropped'));
    expect(result).toEqual({ outcome: 'closed' });
  });

  it('sends a posting read earlier this session to the API again, and goes by the new answer', async () => {
    await sendAnswered(READ, answerKnown('passed'));
    const outcome = check();
    await settle();
    await readInCheckTab(answerKnown('dropped'));
    expect(api.posted).toEqual([READ.url, READ.url]);
    expect(await outcome).toEqual({ outcome: 'closed' });
  });

  it('only opens a posting on another board, in a tab behind', async () => {
    const url = 'https://boards.greenhouse.io/acme/jobs/123';
    api.hold(7, url);
    expect(await check(7)).toEqual({ outcome: 'opened' });
    expect(browser.created).toEqual([{ id: 100, url, active: false }]);
  });

  it('reaches the API when the popup saved its URL with a trailing slash', async () => {
    // `//api/...` falls to the dashboard's catch-all and answers HTML, which no JSON read survives.
    browser.local.apiUrl = `${DEFAULT_API_URL}/`;
    const url = 'https://boards.greenhouse.io/acme/jobs/123';
    api.hold(7, url);
    expect(await check(7)).toEqual({ outcome: 'opened' });
    expect(api.requests).toContain('GET /api/jobs/7');
  });

  it('fails, opening nothing, for a job not on record, an API out of reach or a URL that is not http', async () => {
    api.hold(8, new TypeError('fetch failed'));
    api.hold(9, 'javascript:alert(1)');
    for (const jobId of [404, 8, 9]) {
      expect(await check(jobId)).toMatchObject({ outcome: 'failed' });
    }
    expect(browser.created).toEqual([]);
  });

  it('tells which tab is a pending check’s, and no other', async () => {
    void check();
    await settle();
    const tabId = browser.created[0]!.id;
    expect(await isCheckTab(tabId)).toBe(true);
    expect(await isCheckTab(tabId + 1)).toBe(false);

    await readInCheckTab(answerKnown('passed'));
    expect(await isCheckTab(tabId)).toBe(false);
  });

  it('answers only the page served from the API’s own origin', async () => {
    const otherPage: Sender = {
      origin: 'http://localhost:5173',
      url: 'http://localhost:5173/',
      tab: { id: 3 },
    };
    expect(await browser.ask<boolean>({ type: 'dashboard-hello' }, DASHBOARD)).toBe(true);
    expect(await browser.ask<boolean>({ type: 'dashboard-hello' }, { url: DASHBOARD.url })).toBe(
      true,
    );
    expect(await browser.ask<boolean>({ type: 'dashboard-hello' }, otherPage)).toBe(false);
    expect(await check(JOB_ID, otherPage)).toMatchObject({ outcome: 'failed' });

    // The popup's API URL moves the dashboard with it.
    browser.local.apiUrl = 'http://localhost:5173';
    expect(await browser.ask<boolean>({ type: 'dashboard-hello' }, DASHBOARD)).toBe(false);
    expect(await check(JOB_ID, DASHBOARD)).toMatchObject({ outcome: 'failed' });
    expect(browser.created).toEqual([]);
    expect(api.requests.filter((r) => r.startsWith('GET /api/jobs/'))).toEqual([]);
  });

  it('refuses a job id that is not a positive integer', async () => {
    expect(await check(-1)).toMatchObject({ outcome: 'failed' });
    expect(await check(1.5)).toMatchObject({ outcome: 'failed' });
    expect(browser.created).toEqual([]);
  });
});
