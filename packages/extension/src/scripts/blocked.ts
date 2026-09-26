import {
  isLocationNotAllowed,
  isWorkTypeMismatch,
  matchesBlacklistedCompany,
} from '@jobbot/core/utils';
import { workTypeOfBadge } from './pane';
import type { CoverSettings } from './shared';
import './blocked.css';

export const COVER_CLASS = 'jobbot-blocked';

// LinkedIn nests a second element under a card's own key; the outer one is the card.
const CARD = '[componentkey^="job-card-component-ref-"]';

// A card's paragraphs run title, company, location, and a dismissed card keeps them.
const COMPANY_LINE = 1;
const LOCATION_LINE = 2;

function findCards(doc: Document): Element[] {
  return [...doc.querySelectorAll(CARD)].filter((el) => !el.parentElement?.closest(CARD));
}

function lineOf(card: Element, index: number): string | undefined {
  return card.querySelectorAll('p')[index]?.textContent?.trim() || undefined;
}

export function companyOf(card: Element): string | undefined {
  return lineOf(card, COMPANY_LINE);
}

// "London Area, United Kingdom (Hybrid)": the place, then the work type in brackets.
const WORK_TYPE_SUFFIX = /\s*\(([^()]+)\)$/;

/** As LinkedIn words it after the location: "London (Hybrid)" → "Hybrid". */
export function workTypeShownOn(card: Element): string | undefined {
  return lineOf(card, LOCATION_LINE)?.match(WORK_TYPE_SUFFIX)?.[1];
}

export function placeOf(card: Element): string | undefined {
  return lineOf(card, LOCATION_LINE)?.replace(WORK_TYPE_SUFFIX, '') || undefined;
}

function workTypeReason(card: Element, settings: CoverSettings): string | null {
  const shown = workTypeShownOn(card);
  if (!shown) return null;
  const workType = workTypeOfBadge(shown);
  if (isWorkTypeMismatch(workType, settings.workTypes)) return shown;
  const place = placeOf(card) ?? null;
  return isLocationNotAllowed(place, workType, settings.allowedLocations)
    ? `${shown} in ${place}`
    : null;
}

function companyReason(card: Element, settings: CoverSettings): string | null {
  const company = companyOf(card);
  return company && matchesBlacklistedCompany(company, settings.blacklistedCompanies)
    ? company
    : null;
}

/** In the classifier's gate order, so the label names the drop reason the dashboard shows. */
function coverTextOf(card: Element, settings: CoverSettings): string | null {
  const reason = workTypeReason(card, settings) ?? companyReason(card, settings);
  return reason ? `Blocked · ${reason}` : null;
}

// No <p> inside: the card is read by counting its paragraphs.
function createCover(doc: Document, text: string): HTMLElement {
  const cover = doc.createElement('div');
  cover.className = COVER_CLASS;
  const label = doc.createElement('span');
  label.textContent = text;
  cover.append(label);
  return cover;
}

/**
 * Covers each card the settings would drop and uncovers the rest. It writes only on
 * a change: the observer that calls this sees its writes and would call it again.
 */
export function showBlocked(doc: Document, settings: CoverSettings): void {
  for (const card of findCards(doc)) {
    const text = coverTextOf(card, settings);
    const cover = card.querySelector(`:scope > .${COVER_CLASS}`);
    if ((cover?.textContent ?? null) === text) continue;
    cover?.remove();
    if (text) card.append(createCover(doc, text));
  }
}
