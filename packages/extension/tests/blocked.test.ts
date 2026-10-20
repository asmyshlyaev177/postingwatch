// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { PlaceVerdicts } from '@postingwatch/api/contract';
import {
  COVER_CLASS,
  CoverReason,
  companyOf,
  placeOf,
  showBlocked,
  workTypeShownOn,
} from '#src/scripts/blocked.js';
import type { JudgedPlaces } from '#src/scripts/blocked.js';
import { NO_COVER_SETTINGS } from '#src/scripts/shared.js';
import type { CoverSettings } from '#src/scripts/shared.js';

/**
 * Four cards saved from a logged-in search results page on 2026-09-26, markup
 * untouched: a plain card, the selected one, one dismissed, and another plain one.
 */
const CARDS = fs.readFileSync(
  path.join(import.meta.dirname, 'fixtures/linkedin-search-cards.html'),
  'utf8',
);

const cards = () => [
  ...document.querySelectorAll('[role="button"][componentkey^="job-card-component-ref-"]'),
];
const labels = () => [...document.querySelectorAll(`.${COVER_CLASS}`)].map((c) => c.textContent);

const blacklist = (...blacklistedCompanies: string[]): CoverSettings => ({
  ...NO_COVER_SETTINGS,
  blacklistedCompanies,
});
const only = (...workTypes: CoverSettings['workTypes']): CoverSettings => ({
  ...NO_COVER_SETTINGS,
  workTypes,
});
// Lowercase, as the API hands them over.
const excluding = (...excludedLocations: string[]): CoverSettings => ({
  ...NO_COVER_SETTINGS,
  excludedLocations,
});
/** How the API's city list read each place. */
const judged = (...verdicts: PlaceVerdicts[]): JudgedPlaces =>
  new Map(verdicts.map((verdict) => [verdict.place, verdict]));

beforeEach(() => {
  document.body.innerHTML = CARDS;
});

describe('reading a card', () => {
  it('reads the company line of each card, a dismissed one included', () => {
    expect(cards().map(companyOf)).toEqual([
      'Umber Bison',
      'Onyx Tundra',
      'Aspen Beacon',
      'Birch Raven',
    ]);
  });

  it('reads the work type LinkedIn appends to the location, when it shows one', () => {
    expect(cards().map(workTypeShownOn)).toEqual(['Remote', 'Remote', 'Hybrid', undefined]);
  });

  it('reads the place without it', () => {
    expect(cards().map(placeOf)).toEqual(['United Kingdom', 'United Kingdom', 'London', 'Prague']);
  });
});

describe('showBlocked', () => {
  it('covers each card of a blacklisted company once, naming the company', () => {
    showBlocked(document, blacklist('Umber Bison'));
    expect(labels()).toEqual(['Company: Umber Bison']);
    // On the card itself, not on the element LinkedIn nests in it under the same key.
    expect(document.querySelector(`.${COVER_CLASS}`)?.parentElement).toBe(cards()[0]);
  });

  it('matches companies the way the classifier does: whole words, any case', () => {
    showBlocked(document, blacklist('onyx', 'Biso', 'aspen beacon'));
    expect(labels()).toEqual(['Company: Onyx Tundra', 'Company: Aspen Beacon']);
  });

  it('covers each card whose work type is not selected, naming it', () => {
    showBlocked(document, only('hybrid', 'on-site'));
    expect(labels()).toEqual(['Work Type: Remote', 'Work Type: Remote']);
  });

  it('keeps a card that shows no work type, and every card when none is selected', () => {
    showBlocked(document, only('on-site'));
    expect(labels()).toEqual(['Work Type: Remote', 'Work Type: Remote', 'Work Type: Hybrid']);
    showBlocked(document, only());
    expect(labels()).toEqual([]);
  });

  describe('a hybrid card and the allowed places', () => {
    const hybridIn = (...allowedLocations: string[]): CoverSettings => ({
      ...only('hybrid', 'remote'),
      allowedLocations,
    });
    const placedIn = (place: string) => {
      document.body.innerHTML = CARDS.replace('>London (Hybrid)<', `>${place} (Hybrid)<`);
    };

    it('covers one certainly outside them, naming the place', () => {
      placedIn('London, England, United Kingdom');
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual(['Location: London, England, United Kingdom (Hybrid)']);
      showBlocked(document, hybridIn('london'));
      expect(labels()).toEqual([]);
    });

    // The server's city list knows every London is outside Georgia; the extension cannot
    // carry it, so the card stays for the classifier and its LLM to judge.
    it('leaves one it cannot place for the classifier', () => {
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual([]);
    });

    it('covers the US state, never a Tbilisi listed beside United States', () => {
      placedIn('Atlanta, Georgia, United States');
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual(['Location: Atlanta, Georgia, United States (Hybrid)']);
      placedIn('Tbilisi, Georgia, United States');
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual([]);
    });

    // LinkedIn often shows the city alone, which only the API's city list can place.
    it('covers one the API placed certainly outside them', () => {
      placedIn('Ramat Gan');
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual([]);
      showBlocked(
        document,
        hybridIn('tbilisi', 'georgia'),
        judged({ place: 'Ramat Gan', allowed: 'not-allowed', excluded: 'not-excluded' }),
      );
      expect(labels()).toEqual(['Location: Ramat Gan (Hybrid)']);
    });

    it('goes by the API once it answers, over the gazetteer', () => {
      placedIn('London, England, United Kingdom');
      showBlocked(
        document,
        hybridIn('tbilisi', 'georgia'),
        judged({
          place: 'London, England, United Kingdom',
          allowed: 'uncertain',
          excluded: 'not-excluded',
        }),
      );
      expect(labels()).toEqual([]);
    });

    it('binds a card that may be remote to no place, whatever the API says', () => {
      document.body.innerHTML = CARDS.replace('>London (Hybrid)<', '>Ramat Gan (Remote)<');
      showBlocked(
        document,
        hybridIn('tbilisi', 'georgia'),
        judged({ place: 'Ramat Gan', allowed: 'not-allowed', excluded: 'not-excluded' }),
      );
      expect(labels()).toEqual([]);
    });
  });

  it('covers a card the API placed in an excluded country, whatever its work type', () => {
    document.body.innerHTML = CARDS.replace('>Prague<', '>Bengaluru<');
    showBlocked(document, excluding('india'));
    expect(labels()).toEqual([]);
    showBlocked(
      document,
      excluding('india'),
      judged({ place: 'Bengaluru', allowed: 'not-allowed', excluded: 'excluded' }),
    );
    expect(labels()).toEqual(['Location: Bengaluru']);
  });

  it('covers each card in an excluded place, naming it, whatever its work type', () => {
    showBlocked(document, excluding('prague'));
    expect(labels()).toEqual(['Location: Prague']);
  });

  // The classifier's rule: every place listed must be certainly excluded.
  it('keeps a card that only shares a word with an excluded country, or lists others too', () => {
    const placedIn = (place: string) => {
      document.body.innerHTML = CARDS.replace('>London (Hybrid)<', `>${place} (Hybrid)<`);
    };
    placedIn('Rotterdam, South Holland, Netherlands');
    showBlocked(document, excluding('cameroon'));
    expect(labels()).toEqual([]);
    placedIn('Poland - Romania - Ukraine');
    showBlocked(document, excluding('ukraine'));
    expect(labels()).toEqual([]);
    placedIn('Kyiv, Ukraine');
    showBlocked(document, excluding('ukraine'));
    expect(labels()).toEqual(['Location: Kyiv, Ukraine']);
  });

  it('excludes a place spelled another way, by the country both resolve to', () => {
    showBlocked(document, excluding('uk'));
    expect(labels()).toEqual(['Location: United Kingdom', 'Location: United Kingdom']);
  });

  // The classifier checks the excluded places after the work type, and before the
  // allowed places and the blacklist.
  it('names an excluded place after the work type, ahead of the allowed places and the company', () => {
    showBlocked(document, { ...only('hybrid'), excludedLocations: ['united kingdom', 'london'] });
    expect(labels()).toEqual(['Work Type: Remote', 'Work Type: Remote', 'Location: London']);

    showBlocked(document, {
      ...excluding('london'),
      allowedLocations: ['tbilisi'],
      blacklistedCompanies: ['Aspen Beacon'],
    });
    expect(labels()).toEqual(['Location: London']);
  });

  // The classifier checks the work type before the blacklist, so that is the drop
  // reason the dashboard shows for the same posting.
  it('names the work type ahead of the company', () => {
    showBlocked(document, {
      ...only('hybrid'),
      blacklistedCompanies: ['Umber Bison'],
    });
    expect(labels()).toEqual(['Work Type: Remote', 'Work Type: Remote']);
  });

  // The stylesheet colours a cover by its reason, so each kind reads apart at a glance.
  it('tags each cover with the kind of reason it names', () => {
    showBlocked(document, {
      ...only('hybrid'),
      excludedLocations: ['london'],
      blacklistedCompanies: ['Birch Raven'],
    });
    const reasons = [...document.querySelectorAll<HTMLElement>(`.${COVER_CLASS}`)].map((c) => [
      c.dataset.reason,
      c.textContent,
    ]);
    expect(reasons).toEqual([
      [CoverReason.workType, 'Work Type: Remote'],
      [CoverReason.workType, 'Work Type: Remote'],
      [CoverReason.location, 'Location: London'],
      [CoverReason.company, 'Company: Birch Raven'],
    ]);
  });

  it('leaves the dismiss button, and a dismissed card’s undo, out of the cover', () => {
    showBlocked(document, blacklist('Umber Bison', 'Aspen Beacon'));
    const [plain, , dismissed] = cards();
    for (const card of [plain!, dismissed!]) {
      const cover = card.querySelector(`.${COVER_CLASS}`);
      const button = card.querySelector('button');
      expect(cover).not.toBeNull();
      expect(button).not.toBeNull();
      expect(cover?.contains(button!)).toBe(false);
    }
    expect(dismissed?.querySelector('button')?.getAttribute('aria-label')).toMatch(/undo$/);
  });

  it('follows the settings and the card: relabels, then uncovers', () => {
    showBlocked(document, blacklist('Umber Bison', 'Birch Raven'));
    // LinkedIn reuses a card element for another posting.
    cards()[0]!.querySelectorAll('p')[1]!.textContent = 'Birch Raven';
    showBlocked(document, blacklist('Umber Bison', 'Birch Raven'));
    expect(labels()).toEqual(['Company: Birch Raven', 'Company: Birch Raven']);

    showBlocked(document, NO_COVER_SETTINGS);
    expect(labels()).toEqual([]);
  });

  // LinkedIn marks the click itself: the dismiss button becomes "<title> job is dismissed, undo".
  describe('once dismissed', () => {
    const opacityOf = (card: Element | undefined) => getComputedStyle(card!).opacity || '1';

    beforeEach(() => {
      const style = document.createElement('style');
      style.textContent = fs.readFileSync(
        path.join(import.meta.dirname, '../src/scripts/blocked.css'),
        'utf8',
      );
      document.head.replaceChildren(style);
    });

    it('fades a blocked card', () => {
      showBlocked(document, only('remote'));
      const [plain, , dismissed] = cards();
      expect(opacityOf(dismissed)).toBe('0.4');
      expect(opacityOf(plain)).toBe('1');
    });

    it('leaves a card that is not blocked to LinkedIn', () => {
      showBlocked(document, blacklist('Umber Bison'));
      expect(opacityOf(cards()[2])).toBe('1');
    });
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

    it('when the page already shows every cover', async () => {
      const settings = {
        ...only('remote'),
        excludedLocations: ['uk'],
        blacklistedCompanies: ['Birch Raven'],
      };
      showBlocked(document, settings);
      expect(await writesOf(() => showBlocked(document, settings))).toHaveLength(0);
    });

    it('when no card is blocked', async () => {
      expect(await writesOf(() => showBlocked(document, blacklist('Globex')))).toHaveLength(0);
      expect(await writesOf(() => showBlocked(document, NO_COVER_SETTINGS))).toHaveLength(0);
    });
  });
});
