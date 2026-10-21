import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import type {
  JobFacts,
  PlacesRequest,
  PlaceVerdicts,
  SubmitResult,
} from '@postingwatch/api/contract';
import type {
  JobMessage,
  JobReply,
  PlacesMessage,
  PlacesReply,
  SentKeysMessage,
  SentKeysReply,
} from '#src/scripts/shared.js';

// The real service worker, run against a fake Chrome, a fake IndexedDB and a fake PostingWatch API.

type Message = JobMessage | PlacesMessage | SentKeysMessage;
type Reply = JobReply | PlacesReply | SentKeysReply;
type Listener = (message: Message, sender: unknown, reply: (reply: Reply) => void) => boolean;
type AlarmListener = (alarm: { name: string }) => void;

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
const KNOWN: SubmitResult = { status: 'known', id: 1, ghost: { verdict: 'clear', signals: [] } };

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
    /** What the content script does with the posting open on the page. */
    send: (facts: JobFacts, cardKey?: string) =>
      new Promise<JobReply>((reply) =>
        onMessage!({ type: 'job', facts, cardKey }, {}, reply as (reply: Reply) => void),
      ),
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
  const next = () => {
    const request = held.shift();
    if (!request) throw new Error('no send is waiting for an answer');
    return request;
  };
  return {
    requests,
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
