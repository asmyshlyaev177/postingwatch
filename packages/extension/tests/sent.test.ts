// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { companyOf, placeOf } from '#src/scripts/blocked.js';
import { SENT_CLASS, showSent } from '#src/scripts/sent.js';
import type { SentPostings } from '#src/scripts/shared.js';

/** The four cards blocked.test.ts reads: a plain one, a viewed one, a dismissed one, a plain one. */
const CARDS = fs.readFileSync(
  path.join(import.meta.dirname, 'fixtures/linkedin-search-cards.html'),
  'utf8',
);
const [PLAIN, VIEWED, DISMISSED, LAST] = ['8745318960', '1239605587', '4981195603', '5509560018'];

const cards = () => [
  ...document.querySelectorAll('[role="button"][componentkey^="job-card-component-ref-"]'),
];
const marks = () => [...document.querySelectorAll(`.${SENT_CLASS}`)];
const markedCards = () => cards().filter((card) => card.querySelector(`.${SENT_CLASS}`));
/** The record the service worker keeps: posting URLs, as the extension sends them. */
const sentOf = (...ids: string[]): SentPostings =>
  Object.fromEntries(ids.map((id) => [`https://www.linkedin.com/jobs/view/${id}/`, 0]));

beforeEach(() => {
  document.body.innerHTML = CARDS;
});

describe('showSent', () => {
  it('marks each card whose posting PostingWatch took once, on the card itself, and no other', () => {
    showSent(document, sentOf(VIEWED, LAST, '4400000000'));
    const [, viewed, , last] = cards();
    expect(markedCards()).toEqual([viewed, last]);
    // Not on the element LinkedIn nests in the card under the same key.
    expect(marks().map((mark) => mark.parentElement)).toEqual([viewed, last]);
  });

  it('names what the mark means, for a screen reader and on hover', () => {
    showSent(document, sentOf(PLAIN));
    const [mark] = marks();
    expect(mark?.getAttribute('role')).toBe('img');
    expect(mark?.getAttribute('aria-label')).toBe('Sent to PostingWatch');
    expect(mark?.getAttribute('title')).toBe('Sent to PostingWatch');
  });

  it('adds no paragraph, so the covers read every card as before', () => {
    showSent(document, sentOf(PLAIN, VIEWED, DISMISSED, LAST));
    expect(cards().map(companyOf)).toEqual([
      'Umber Bison',
      'Onyx Tundra',
      'Aspen Beacon',
      'Birch Raven',
    ]);
    expect(cards().map(placeOf)).toEqual(['United Kingdom', 'United Kingdom', 'London', 'Prague']);
  });

  it('follows the record and the card: unmarks a posting it no longer holds, or a reused card', () => {
    showSent(document, sentOf(PLAIN, VIEWED));
    showSent(document, sentOf(VIEWED));
    expect(markedCards()).toEqual([cards()[1]]);

    // LinkedIn reuses a card element for another posting.
    cards()[1]!.setAttribute('componentkey', 'job-card-component-ref-4400000000');
    showSent(document, sentOf(VIEWED));
    expect(marks()).toEqual([]);
  });

  // The content script's own MutationObserver sees every write this makes.
  describe('writes nothing', () => {
    const writesOf = async (act: () => void): Promise<MutationRecord[]> => {
      const writes: MutationRecord[] = [];
      const observer = new MutationObserver((records) => writes.push(...records));
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
      act();
      await Promise.resolve();
      writes.push(...observer.takeRecords());
      observer.disconnect();
      return writes;
    };

    it('when the page already shows every mark', async () => {
      const sent = sentOf(PLAIN, DISMISSED);
      showSent(document, sent);
      expect(await writesOf(() => showSent(document, sent))).toHaveLength(0);
    });

    it('when no card was sent', async () => {
      expect(await writesOf(() => showSent(document, sentOf('4400000000')))).toHaveLength(0);
      expect(await writesOf(() => showSent(document, {}))).toHaveLength(0);
    });
  });
});
