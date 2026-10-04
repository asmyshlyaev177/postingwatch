// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { PlaceVerdicts } from '@jobbot/api/contract';
import { COVER_CLASS } from '#src/scripts/blocked.js';
import type { CoverSettings, PlacesMessage, PlacesReply } from '#src/scripts/shared.js';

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

function fakeChrome(coverSettings: CoverSettings) {
  const local: Record<string, unknown> = { coverSettings };
  const listeners: StorageListener[] = [];
  const asked: PlacesMessage[] = [];
  const waiting: ((reply: PlacesReply) => void)[] = [];
  const chrome = {
    runtime: {
      sendMessage: (message: { type: string }) => {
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
    /** The worker answering the oldest question still open. */
    answer: (reply: PlacesReply) => waiting.shift()!(reply),
    /** The worker storing new settings it read off the API. */
    changeSettings: (settings: CoverSettings) => {
      local.coverSettings = settings;
      for (const listener of listeners)
        listener({ coverSettings: { newValue: settings } }, 'local');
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

async function openPage(settings = SETTINGS): Promise<void> {
  browser = fakeChrome(settings);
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
    expect(labels()).toEqual(['Blocked · Hybrid in Ramat Gan']);

    redraw();
    await settle();
    expect(browser.asked).toHaveLength(1);
  });

  it('are asked again under new settings, the old readings forgotten', async () => {
    await openPage();
    await settle();
    browser.answer({ ok: true, verdicts: verdicts('not-allowed') });
    await settle();
    expect(labels()).toEqual(['Blocked · Hybrid in Ramat Gan']);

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
    expect(labels()).toEqual(['Blocked · Hybrid in Ramat Gan']);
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
