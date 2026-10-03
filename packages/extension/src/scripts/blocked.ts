// Without the server's city list: fewer places are certain, and an uncertain card stays uncovered.
import { locationExclusion } from '@jobbot/core/location/excluded';
import { isLocationNotAllowed } from '@jobbot/core/location/place-resolve';
import type { WorkType } from '@jobbot/core/types';
import {
  acceptedWorkTypes,
  isWorkTypeMismatch,
  matchesBlacklistedCompany,
} from '@jobbot/core/utils';
import { findCards } from './cards';
import { workTypeOfBadge } from './pane';
import type { CoverSettings } from './shared';
import './blocked.css';

export const COVER_CLASS = 'jobbot-blocked';

// A card's paragraphs run title, company, location, and a dismissed card keeps them.
const COMPANY_LINE = 1;
const LOCATION_LINE = 2;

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

/** A card names one arrangement, or none LinkedIn's wording maps to one. */
function workTypesOf(shown: string): WorkType[] {
  const type = workTypeOfBadge(shown);
  return type ? [type] : [];
}

export function placeOf(card: Element): string | undefined {
  return lineOf(card, LOCATION_LINE)?.replace(WORK_TYPE_SUFFIX, '') || undefined;
}

function workTypeReason(card: Element, settings: CoverSettings): string | null {
  const shown = workTypeShownOn(card);
  return shown && isWorkTypeMismatch(workTypesOf(shown), settings.workTypes) ? shown : null;
}

function excludedPlaceReason(card: Element, settings: CoverSettings): string | null {
  const place = placeOf(card);
  return place && locationExclusion(place, settings.excludedLocations) === 'excluded'
    ? place
    : null;
}

function notAllowedPlaceReason(card: Element, settings: CoverSettings): string | null {
  const shown = workTypeShownOn(card);
  if (!shown) return null;
  const place = placeOf(card) ?? null;
  const workTypes = acceptedWorkTypes(workTypesOf(shown), settings.workTypes);
  return isLocationNotAllowed(place, workTypes, settings.allowedLocations)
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
  const reason =
    workTypeReason(card, settings) ??
    excludedPlaceReason(card, settings) ??
    notAllowedPlaceReason(card, settings) ??
    companyReason(card, settings);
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
