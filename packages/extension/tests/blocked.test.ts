// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { PlaceVerdicts } from '@postingwatch/api/contract';
import {
  COVER_CLASS,
  CoverReason,
  cardKeyOf,
  companyOf,
  placeOf,
  showBlocked,
  workTypeShownOn,
} from '#src/scripts/blocked.js';
import type { JudgedPlaces, SentCopies } from '#src/scripts/blocked.js';
import { jobIdOf } from '#src/scripts/cards.js';
import { postingUrl } from '#src/scripts/pane.js';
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

  it('takes a card that shows no work type as on-site, and keeps every card when none is selected', () => {
    showBlocked(document, only('on-site'));
    expect(labels()).toEqual(['Work Type: Remote', 'Work Type: Remote', 'Work Type: Hybrid']);
    showBlocked(document, only('remote'));
    expect(labels()).toEqual(['Work Type: Hybrid', 'Work Type: On-site']);
    showBlocked(document, only());
    expect(labels()).toEqual([]);
  });

  it('binds a card that shows no work type to the allowed places, as an on-site one', () => {
    showBlocked(
      document,
      { ...only('on-site'), allowedLocations: ['tbilisi', 'georgia'] },
      judged({ place: 'Prague', allowed: 'not-allowed', excluded: 'not-excluded' }),
    );
    expect(labels()).toEqual([
      'Work Type: Remote',
      'Work Type: Remote',
      'Work Type: Hybrid',
      'Location: Prague (On-site)',
    ]);
  });

  describe('a hybrid card and the allowed places', () => {
    const hybridIn = (...allowedLocations: string[]): CoverSettings => ({
      ...only('hybrid', 'remote'),
      allowedLocations,
    });
    // The last card shows no work type, so these settings cover it as on-site.
    const ON_SITE = 'Work Type: On-site';
    const placedIn = (place: string) => {
      document.body.innerHTML = CARDS.replace('>London (Hybrid)<', `>${place} (Hybrid)<`);
    };

    it('covers one certainly outside them, naming the place', () => {
      placedIn('London, England, United Kingdom');
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual(['Location: London, England, United Kingdom (Hybrid)', ON_SITE]);
      showBlocked(document, hybridIn('london'));
      expect(labels()).toEqual([ON_SITE]);
    });

    // The server's city list knows every London is outside Georgia; the extension cannot
    // carry it, so the card stays for the classifier and its LLM to judge.
    it('leaves one it cannot place for the classifier', () => {
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual([ON_SITE]);
    });

    it('covers the US state, never a Tbilisi listed beside United States', () => {
      placedIn('Atlanta, Georgia, United States');
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual(['Location: Atlanta, Georgia, United States (Hybrid)', ON_SITE]);
      placedIn('Tbilisi, Georgia, United States');
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual([ON_SITE]);
    });

    // LinkedIn often shows the city alone, which only the API's city list can place.
    it('covers one the API placed certainly outside them', () => {
      placedIn('Ramat Gan');
      showBlocked(document, hybridIn('tbilisi', 'georgia'));
      expect(labels()).toEqual([ON_SITE]);
      showBlocked(
        document,
        hybridIn('tbilisi', 'georgia'),
        judged({ place: 'Ramat Gan', allowed: 'not-allowed', excluded: 'not-excluded' }),
      );
      expect(labels()).toEqual(['Location: Ramat Gan (Hybrid)', ON_SITE]);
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
      expect(labels()).toEqual([ON_SITE]);
    });

    it('binds a card that may be remote to no place, whatever the API says', () => {
      document.body.innerHTML = CARDS.replace('>London (Hybrid)<', '>Ramat Gan (Remote)<');
      showBlocked(
        document,
        hybridIn('tbilisi', 'georgia'),
        judged({ place: 'Ramat Gan', allowed: 'not-allowed', excluded: 'not-excluded' }),
      );
      expect(labels()).toEqual([ON_SITE]);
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

  it('names an excluded place after the work type, ahead of the allowed places', () => {
    showBlocked(document, { ...only('hybrid'), excludedLocations: ['united kingdom', 'london'] });
    expect(labels()).toEqual([
      'Work Type: Remote',
      'Work Type: Remote',
      'Location: London',
      'Work Type: On-site',
    ]);

    showBlocked(document, { ...excluding('london'), allowedLocations: ['tbilisi'] });
    expect(labels()).toEqual(['Location: London']);
  });

  it('names the company ahead of the work type and the place', () => {
    showBlocked(document, {
      ...only('hybrid'),
      excludedLocations: ['united kingdom', 'london'],
      allowedLocations: ['tbilisi'],
      blacklistedCompanies: ['Umber Bison', 'Aspen Beacon'],
    });
    expect(labels()).toEqual([
      'Company: Umber Bison',
      'Work Type: Remote',
      'Company: Aspen Beacon',
      'Work Type: On-site',
    ]);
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

// A company posts one opening in many places at once: the first card sent stands for the rest.
describe('the copies of a posting sent lately', () => {
  const SENT_TITLE = 'Full-Stack Engineer (Frontend-focused) | $55/hr Remote';
  const LOGO = 'https://media.licdn.com/dms/image/v2/D4D0BAQ/company-logo_100_100/0/1700000000000';
  // LinkedIn signs each logo URL afresh, so two cards of one company differ in the query.
  const withLogos = (...srcs: (string | null | undefined)[]) =>
    cards().forEach((card, i) => {
      const img = card.querySelector('figure img');
      if (srcs[i] === null) img?.remove();
      else if (srcs[i]) img?.setAttribute('src', srcs[i]);
    });
  /** The last card turned into the first's opening, posted in Prague. */
  const placeCopy = () => {
    document.body.innerHTML = CARDS.replaceAll(
      'Senior Web Developer - AI &amp; Data Governance Portals',
      () => SENT_TITLE,
    ).replace('>Birch Raven<', '>Umber Bison<');
    withLogos(`${LOGO}?e=1761955200&t=first`, null, null, `${LOGO}?e=1761955200&t=second`);
  };
  const sentFirst = (): SentCopies => ({
    keys: new Set([cardKeyOf(cards()[0]!)!]),
    sent: { [postingUrl(jobIdOf(cards()[0]!)!)]: Date.now() },
  });

  it('keys a card by its shown title and its logo, whatever the place and the logo’s query', () => {
    placeCopy();
    const [first, , , copy] = cards().map(cardKeyOf);
    expect(first).toBe(`${SENT_TITLE}\n${LOGO}`);
    expect(copy).toBe(first);
  });

  // The title's line also carries "Selected, … (Verified job)" for a screen reader.
  it('keys a selected or verified card by the title it shows', () => {
    expect(cardKeyOf(cards()[1]!)).toBe('Frontend Developer\nhttps://example.com/image.png');
  });

  it('gives no key to a card that shows no logo', () => {
    withLogos(null);
    expect(cardKeyOf(cards()[0]!)).toBeUndefined();
  });

  it('leaves a card whose title differs from the one sent, if only in case or spacing', () => {
    placeCopy();
    for (const span of cards()[3]!.querySelectorAll('p:first-of-type > span')) {
      span.textContent = SENT_TITLE.replace('Engineer', 'engineer');
    }
    showBlocked(document, NO_COVER_SETTINGS, undefined, sentFirst());
    expect(labels()).toEqual([]);
  });

  it('labels a copy of a posting sent under another card, and never the one sent', () => {
    placeCopy();
    showBlocked(document, NO_COVER_SETTINGS, undefined, sentFirst());
    const covers = [...document.querySelectorAll<HTMLElement>(`.${COVER_CLASS}`)];
    expect(covers.map((c) => [c.parentElement, c.dataset.reason, c.textContent])).toEqual([
      [cards()[3], CoverReason.duplicate, 'Duplicate?'],
    ]);
  });

  it('leaves a card of the same title under another company’s logo', () => {
    placeCopy();
    withLogos(undefined, undefined, undefined, 'https://media.licdn.com/dms/image/v2/OTHER/logo');
    showBlocked(document, NO_COVER_SETTINGS, undefined, sentFirst());
    expect(labels()).toEqual([]);
  });

  it('names a copy ahead of its work type and place, and after a blacklisted company', () => {
    placeCopy();
    cards()[3]!.querySelectorAll('p')[2]!.textContent = 'Prague (Remote)';
    showBlocked(
      document,
      { ...only('hybrid'), excludedLocations: ['prague'] },
      undefined,
      sentFirst(),
    );
    // The first card is the one sent: its own reason stands.
    expect(labels()).toEqual(['Work Type: Remote', 'Work Type: Remote', 'Duplicate?']);

    showBlocked(document, blacklist('Umber Bison'), undefined, sentFirst());
    expect(labels()).toEqual(['Company: Umber Bison', 'Company: Umber Bison']);
  });
});
