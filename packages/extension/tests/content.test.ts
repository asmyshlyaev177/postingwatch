// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { JobFacts, PlaceVerdicts } from '@postingwatch/api/contract';
import { COVER_CLASS, cardKeyOf } from '#src/scripts/blocked.js';
import { findCards, jobIdOf } from '#src/scripts/cards.js';
import { NOTICE_ID } from '#src/scripts/notice.js';
import { SENT_CLASS } from '#src/scripts/sent.js';
import type {
  CoverSettings,
  JobMessage,
  JobReply,
  PlacesMessage,
  PlacesReply,
  SentKeysMessage,
  SentKeysReply,
} from '#src/scripts/shared.js';
import { keyedPaneBody } from './keyed-pane.js';

// The real content script on the saved search cards, over a fake Chrome whose worker the test answers.

const CARDS = fs
  .readFileSync(path.join(import.meta.dirname, 'fixtures/linkedin-search-cards.html'), 'utf8')
  .replace('>London (Hybrid)<', '>Ramat Gan (Hybrid)<');
// Pinned here, not imported, so a change to the content script's constant fails these tests.
const SETTLE_MS = 500;
const SETTINGS: CoverSettings = {
  workTypes: ['remote', 'hybrid', 'on-site'],
  allowedLocations: ['tbilisi', 'georgia'],
  excludedLocations: ['india'],
  blacklistedCompanies: [],
};
/** The cards' places, each once: two cards show the same one. */
const PLACES = ['United Kingdom', 'Ramat Gan', 'Prague'];

type StorageListener = (changes: Record<string, unknown>, area: string) => void;

function fakeChrome(coverSettings: CoverSettings, isCheckTab: boolean) {
  const local: Record<string, unknown> = { coverSettings };
  const listeners: StorageListener[] = [];
  const asked: PlacesMessage[] = [];
  const waiting: ((reply: PlacesReply) => void)[] = [];
  const sent: JobFacts[] = [];
  const cardKeys: (string | undefined)[] = [];
  const askedKeys: string[][] = [];
  const keysWaiting: ((reply: SentKeysReply) => void)[] = [];
  const chrome = {
    runtime: {
      sendMessage: (message: { type: string }) => {
        if (message.type === 'job') {
          sent.push((message as JobMessage).facts);
          cardKeys.push((message as JobMessage).cardKey);
          return Promise.resolve<JobReply>({ ok: true, status: 'queued', ghost: null });
        }
        if (message.type === 'is-check-tab') return Promise.resolve(isCheckTab);
        if (message.type === 'sent-keys') {
          askedKeys.push((message as SentKeysMessage).keys);
          return new Promise<SentKeysReply>((reply) => keysWaiting.push(reply));
        }
        if (message.type !== 'places') return Promise.resolve(undefined);
        asked.push(message as PlacesMessage);
        return new Promise<PlacesReply>((reply) => waiting.push(reply));
      },
    },
    storage: {
      local: { get: async (key: string) => ({ [key]: structuredClone(local[key]) }) },
      onChanged: { addListener: (listener: StorageListener) => listeners.push(listener) },
    },
  };
  return {
    chrome,
    asked,
    /** The postings the worker was handed, in order. */
    sent,
    /** The card key handed over with each posting. */
    cardKeys,
    /** The keys of each question about the cards' keys. */
    askedKeys,
    /** The worker answering the oldest question about keys, finding these among those sent. */
    answerKeys: (...found: string[]) => keysWaiting.shift()!({ ok: true, sent: found }),
    /** The worker answering the oldest question still open. */
    answer: (reply: PlacesReply) => waiting.shift()!(reply),
    /** The worker storing new settings it read off the API. */
    changeSettings: (settings: CoverSettings) => {
      local.coverSettings = settings;
      for (const listener of listeners)
        listener({ coverSettings: { newValue: settings } }, 'local');
    },
    /** The worker storing a posting the API took. */
    markSent: (url: string) => {
      const sentPostings = { ...(local.sentPostings as object), [url]: Date.now() };
      local.sentPostings = sentPostings;
      for (const listener of listeners)
        listener({ sentPostings: { newValue: sentPostings } }, 'local');
    },
  };
}

let browser: ReturnType<typeof fakeChrome>;

const labels = () => [...document.querySelectorAll(`.${COVER_CLASS}`)].map((c) => c.textContent);
const verdicts = (allowed: PlaceVerdicts['allowed'], places = PLACES): PlaceVerdicts[] =>
  places.map((place) => ({ place, allowed, excluded: 'not-excluded' }));
/** The page goes quiet for long enough that the content script makes a pass. */
const settle = () => vi.advanceTimersByTimeAsync(SETTLE_MS);
/** LinkedIn redraws part of the list. */
const redraw = () => document.body.append(document.createElement('div'));

async function openPage(settings = SETTINGS, isCheckTab = false): Promise<void> {
  browser = fakeChrome(settings, isCheckTab);
  vi.stubGlobal('chrome', browser.chrome);
  vi.resetModules();
  await import('#src/scripts/content.js');
}

beforeEach(() => {
  vi.useFakeTimers();
  // A new root: the content script of an earlier test still observes the old one.
  document.documentElement.remove();
  document.append(document.createElement('html'));
  document.documentElement.innerHTML = `<head></head><body>${CARDS}</body>`;
});

afterEach(() => {
  history.replaceState(null, '', '/');
  Reflect.deleteProperty(document, 'visibilityState');
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the places the cards show', () => {
  it('are asked of the worker once each, and a card is covered by the answer', async () => {
    await openPage();
    await settle();
    expect(browser.asked).toEqual([
      {
        type: 'places',
        places: PLACES,
        allowedLocations: SETTINGS.allowedLocations,
        excludedLocations: SETTINGS.excludedLocations,
      },
    ]);
    // The gazetteer alone cannot place a bare city.
    expect(labels()).toEqual([]);

    redraw();
    await settle();
    expect(browser.asked).toHaveLength(1);

    browser.answer({ ok: true, verdicts: verdicts('not-allowed') });
    await settle();
    expect(labels()).toEqual(['Location: Ramat Gan (Hybrid)', 'Location: Prague (On-site)']);

    redraw();
    await settle();
    expect(browser.asked).toHaveLength(1);
  });

  it('are asked again under new settings, the old readings forgotten', async () => {
    await openPage();
    await settle();
    browser.answer({ ok: true, verdicts: verdicts('not-allowed') });
    await settle();
    expect(labels()).toEqual(['Location: Ramat Gan (Hybrid)', 'Location: Prague (On-site)']);

    browser.changeSettings({ ...SETTINGS, allowedLocations: ['israel'] });
    await settle();
    expect(labels()).toEqual([]);
    expect(browser.asked.map((message) => message.allowedLocations)).toEqual([
      ['tbilisi', 'georgia'],
      ['israel'],
    ]);
  });

  it('are asked again under new settings, an answer to the old ones dropped', async () => {
    await openPage();
    await settle();
    browser.changeSettings({ ...SETTINGS, allowedLocations: ['batumi'] });
    await settle();

    browser.answer({ ok: true, verdicts: verdicts('not-allowed') });
    await settle();
    expect(labels()).toEqual([]);
    expect(browser.asked.map((message) => message.allowedLocations)).toEqual([
      ['tbilisi', 'georgia'],
      ['batumi'],
    ]);

    browser.answer({ ok: true, verdicts: verdicts('not-allowed') });
    await settle();
    expect(labels()).toEqual(['Location: Ramat Gan (Hybrid)', 'Location: Prague (On-site)']);
  });

  it('are asked again on the next change after the worker could not answer', async () => {
    await openPage();
    await settle();
    browser.answer({ ok: false });
    await settle();
    expect(browser.asked).toHaveLength(1);

    redraw();
    await settle();
    expect(browser.asked).toHaveLength(2);
  });

  it('are asked nothing about while the settings name no place', async () => {
    await openPage({ ...SETTINGS, allowedLocations: [], excludedLocations: [] });
    await settle();
    expect(browser.asked).toEqual([]);
  });
});

describe('the sent checkmark', () => {
  const ticked = () =>
    [...document.querySelectorAll(`.${SENT_CLASS}`)].map((mark) =>
      mark.parentElement?.getAttribute('componentkey'),
    );

  // LinkedIn keeps redrawing the list while a pane loads, which would hold a settled pass back.
  it('shows as soon as the worker stores the posting, without waiting for the page to settle', async () => {
    await openPage();
    await settle();
    expect(ticked()).toEqual([]);
    browser.markSent('https://www.linkedin.com/jobs/view/8745318960/');
    redraw();
    await vi.advanceTimersByTimeAsync(0);
    expect(ticked()).toEqual(['job-card-component-ref-8745318960']);
  });
});

describe('the notice about the posting the URL names', () => {
  const ID = '4000000042';
  // Pinned here, not imported, like SETTLE_MS.
  const UNREAD_GRACE_MS = 5_000;
  const UNREADABLE =
    "PostingWatch can't find this posting on the page and sent nothing. LinkedIn may have changed its layout.";
  const notice = () => document.getElementById(NOTICE_ID)?.textContent ?? null;
  const sentUrls = () => browser.sent.map((facts) => facts.url);

  /** The search, selected on the posting, with what the page shows of it. */
  async function openPosting(pane: string): Promise<void> {
    history.replaceState(null, '', `/jobs/search-results/?currentJobId=${ID}`);
    document.body.innerHTML = pane;
    await openPage();
  }

  it('waits out the time a pane takes to draw, then says the posting was not found', async () => {
    await openPosting('');
    await settle();
    // A pass just short of the grace, on one of LinkedIn's redraws, still says nothing.
    await vi.advanceTimersByTimeAsync(UNREAD_GRACE_MS - 2 * SETTLE_MS);
    redraw();
    await settle();
    expect(notice()).toBeNull();

    // The grace ends with a pass of its own: the page may have gone quiet by then.
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await settle();
    expect(notice()).toBe(UNREADABLE);
    expect(browser.sent).toEqual([]);
  });

  it('is taken down once the posting shows, and the posting is sent', async () => {
    await openPosting('');
    await vi.advanceTimersByTimeAsync(SETTLE_MS + UNREAD_GRACE_MS + SETTLE_MS);
    expect(notice()).toBe(UNREADABLE);

    document.body.insertAdjacentHTML('beforeend', keyedPaneBody(ID));
    await settle();
    expect(notice()).toBeNull();
    expect(sentUrls()).toEqual([`https://www.linkedin.com/jobs/view/${ID}/`]);
  });

  it('names what a posting was read without, and the posting is still sent', async () => {
    await openPosting(keyedPaneBody(ID));
    // The meta line and the badges gone, as a change to LinkedIn's layout would lose them.
    document.querySelector('p strong')?.closest('p')?.remove();
    for (const badge of document.querySelectorAll('a[href*="currentJobId"]')) badge.remove();
    await settle();
    expect(sentUrls()).toEqual([`https://www.linkedin.com/jobs/view/${ID}/`]);
    expect(notice()).toBe(
      "PostingWatch couldn't read this posting's location and date. LinkedIn may have changed its layout.",
    );
  });

  it('says nothing about a posting read whole', async () => {
    await openPosting(keyedPaneBody(ID));
    await vi.advanceTimersByTimeAsync(SETTLE_MS + UNREAD_GRACE_MS + SETTLE_MS);
    expect(sentUrls()).toEqual([`https://www.linkedin.com/jobs/view/${ID}/`]);
    expect(notice()).toBeNull();
  });

  it('says nothing on a page that names no posting', async () => {
    await openPage();
    await vi.advanceTimersByTimeAsync(SETTLE_MS + UNREAD_GRACE_MS + SETTLE_MS);
    expect(notice()).toBeNull();
  });
});

// The dashboard's Check New opens each LinkedIn posting in a tab behind the one looked at.
describe('a posting open in a tab behind', () => {
  const ID = '4487248728';

  async function openBehind(isCheckTab: boolean): Promise<void> {
    history.replaceState(null, '', `/jobs/view/${ID}/`);
    document.body.innerHTML = keyedPaneBody(ID);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await openPage(SETTINGS, isCheckTab);
  }

  it('is sent from a tab the worker opened to check it', async () => {
    await openBehind(true);
    await settle();
    await settle();
    expect(browser.sent.map((facts) => facts.url)).toEqual([
      `https://www.linkedin.com/jobs/view/${ID}/`,
    ]);
  });

  // A kept tab the user goes on browsing in is an ordinary tab again.
  it('is the only posting a check tab sends while hidden', async () => {
    await openBehind(true);
    await settle();
    await settle();
    const other = '4000000099';
    history.replaceState(null, '', `/jobs/search-results/?currentJobId=${other}`);
    document.body.innerHTML = keyedPaneBody(other);
    await settle();
    await settle();
    expect(browser.sent.map((facts) => facts.url)).toEqual([
      `https://www.linkedin.com/jobs/view/${ID}/`,
    ]);
  });

  it('is not sent from any other tab', async () => {
    await openBehind(false);
    await settle();
    await settle();
    expect(browser.sent).toEqual([]);
  });
});

describe('the copies of a posting sent lately', () => {
  const SENT_TITLE = 'Full-Stack Engineer (Frontend-focused) | $55/hr Remote';
  /** The last card turned into the first's opening, posted elsewhere by the same company. */
  const COPIED = CARDS.replaceAll(
    'Senior Web Developer - AI &amp; Data Governance Portals',
    () => SENT_TITLE,
  ).replace('>Birch Raven<', '>Umber Bison<');
  const cardsShown = () => findCards(document);
  const keyOf = (index: number) => cardKeyOf(cardsShown()[index]!)!;
  const urlOf = (index: number) =>
    `https://www.linkedin.com/jobs/view/${jobIdOf(cardsShown()[index]!)}/`;

  beforeEach(() => {
    document.body.innerHTML = COPIED;
  });

  it('are asked about once per key, and the copy is labelled once its key is found', async () => {
    await openPage();
    await settle();
    // Three keys: the copy shares the first card's.
    expect(browser.askedKeys).toEqual([[keyOf(0), keyOf(1), keyOf(2)]]);
    redraw();
    await settle();
    expect(browser.askedKeys).toHaveLength(1);

    browser.answerKeys(keyOf(0));
    await settle();
    // Neither card was sent from here, so both are flagged.
    expect(labels()).toEqual(['Duplicate?', 'Duplicate?']);
  });

  it('are asked again after a send from any tab, and the card sent is not flagged', async () => {
    await openPage();
    await settle();
    browser.answerKeys();
    await settle();
    expect(labels()).toEqual([]);

    // Another tab sends the first card; the worker stores its key, then its checkmark.
    browser.markSent(urlOf(0));
    await settle();
    expect(browser.askedKeys).toEqual([
      [keyOf(0), keyOf(1), keyOf(2)],
      [keyOf(0), keyOf(1), keyOf(2)],
    ]);
    browser.answerKeys(keyOf(0));
    await settle();
    expect(labels()).toEqual(['Duplicate?']);
    expect(document.querySelector(`.${COVER_CLASS}`)?.parentElement).toBe(cardsShown()[3]);
  });

  it('drop an answer read before a send, and ask again', async () => {
    await openPage();
    await settle();
    browser.markSent(urlOf(0));
    browser.answerKeys();
    await settle();
    expect(browser.askedKeys).toHaveLength(2);

    browser.answerKeys(keyOf(0));
    await settle();
    expect(labels()).toEqual(['Duplicate?']);
  });

  it('hand the open card’s key to the worker with its posting', async () => {
    const id = jobIdOf(cardsShown()[0]!)!;
    history.replaceState(null, '', `/jobs/search-results/?currentJobId=${id}`);
    document.body.insertAdjacentHTML('beforeend', keyedPaneBody(id));
    await openPage();
    await settle();
    expect(browser.sent.map((facts) => facts.url)).toEqual([urlOf(0)]);
    expect(browser.cardKeys).toEqual([keyOf(0)]);
  });

  // Without a key the worker stores nothing, so the posting stands for no copies.
  it('hand no key for an open card that shows no logo, its posting still sent', async () => {
    const id = jobIdOf(cardsShown()[0]!)!;
    cardsShown()[0]!.querySelector('figure img')?.remove();
    history.replaceState(null, '', `/jobs/search-results/?currentJobId=${id}`);
    document.body.insertAdjacentHTML('beforeend', keyedPaneBody(id));
    await openPage();
    await settle();
    expect(browser.sent.map((facts) => facts.url)).toEqual([urlOf(0)]);
    expect(browser.cardKeys).toEqual([undefined]);
  });
});
