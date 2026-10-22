import type { PlaceVerdicts } from '@postingwatch/api/contract';
import { locationExclusion } from '@postingwatch/core/location/excluded';
import { isBoundByPlace, locationVerdict } from '@postingwatch/core/location/place-resolve';
import type { WorkType } from '@postingwatch/core/types';
import {
  acceptedWorkTypes,
  isWorkTypeMismatch,
  matchesBlacklistedCompany,
} from '@postingwatch/core/utils';
import { findCards } from './cards';
import { UNLABELLED_WORK_TYPE, workTypeOfBadge } from './pane';
import { isSent } from './sent';
import type { CoverSettings, SentPostings } from './shared';
import './blocked.css';

export const COVER_CLASS = 'postingwatch-blocked';

/** How the API's city list read each place, by the place as a card words it. */
export type JudgedPlaces = ReadonlyMap<string, PlaceVerdicts>;

const NONE_JUDGED: JudgedPlaces = new Map();

/** The card keys the worker found among those sent lately, and the postings sent: a card's copies. */
export interface SentCopies {
  keys: ReadonlySet<string>;
  sent: SentPostings;
}

const NO_COPIES: SentCopies = { keys: new Set(), sent: {} };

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

const WORK_TYPE_NAME: Record<WorkType, string> = {
  remote: 'Remote',
  hybrid: 'Hybrid',
  'on-site': 'On-site',
};

function workTypeOf(card: Element): WorkType {
  return workTypeOfBadge(workTypeShownOn(card) ?? '') ?? UNLABELLED_WORK_TYPE;
}

export function placeOf(card: Element): string | undefined {
  return lineOf(card, LOCATION_LINE)?.replace(WORK_TYPE_SUFFIX, '') || undefined;
}

// The title's line also holds a screen reader's wording, "Selected, … (Verified job)", which
// changes as the card is selected; the shown title is the hidden-from-readers half.
function titleOf(card: Element): string | undefined {
  const shown = card.querySelector('p')?.querySelector(':scope > span[aria-hidden="true"]');
  return shown?.textContent?.trim() || undefined;
}

/** The logo's image without its query, which LinkedIn signs afresh on each page load. */
function logoOf(card: Element): string | undefined {
  const src = card.querySelector('figure img')?.getAttribute('src');
  if (!src) return undefined;
  try {
    const { protocol, origin, pathname } = new URL(src);
    return protocol === 'https:' ? origin + pathname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The title and company logo, which a company's one opening posted in many places shares while
 * its location differs.
 */
export function cardKeyOf(card: Element): string | undefined {
  const title = titleOf(card);
  // None without a logo: companies that show none hardly ever post one opening twice.
  const logo = logoOf(card);
  return title && logo ? `${title}\n${logo}` : undefined;
}

/** Each place the cards show, once, for the API to read. */
export function placesShown(doc: Document): string[] {
  const places = findCards(doc).map(placeOf);
  return [...new Set(places.filter((place): place is string => !!place))];
}

/** Why a card is covered; the stylesheet colours its label by this. */
export const CoverReason = {
  workType: 'work-type',
  location: 'location',
  company: 'company',
  duplicate: 'duplicate',
} as const;
export type CoverReason = (typeof CoverReason)[keyof typeof CoverReason];

const REASON_NAME: Record<Exclude<CoverReason, typeof CoverReason.duplicate>, string> = {
  [CoverReason.workType]: 'Work Type',
  [CoverReason.location]: 'Location',
  [CoverReason.company]: 'Company',
};

interface Cover {
  reason: CoverReason;
  text: string;
}

const coverFor = (reason: keyof typeof REASON_NAME, value: string | null): Cover | null =>
  value ? { reason, text: `${REASON_NAME[reason]}: ${value}` } : null;

function workTypeValue(card: Element, settings: CoverSettings): string | null {
  const type = workTypeOf(card);
  return isWorkTypeMismatch([type], settings.workTypes) ? WORK_TYPE_NAME[type] : null;
}

// The API's reading is the classifier's own, so it decides once given; the gazetteer alone stands
// in until then, and leaves a bare city ("Ramat Gan") uncertain, so its card uncovered.
function excludedPlaceValue(
  card: Element,
  settings: CoverSettings,
  judged: JudgedPlaces,
): string | null {
  const place = placeOf(card);
  if (!place) return null;
  const verdict =
    judged.get(place)?.excluded ?? locationExclusion(place, settings.excludedLocations);
  return verdict === 'excluded' ? place : null;
}

// Worded as the card's own location line, because the place is barred only for this work type.
function notAllowedPlaceValue(
  card: Element,
  settings: CoverSettings,
  judged: JudgedPlaces,
): string | null {
  const place = placeOf(card);
  if (!place) return null;
  const type = workTypeOf(card);
  const workTypes = acceptedWorkTypes([type], settings.workTypes);
  if (!isBoundByPlace(workTypes, settings.allowedLocations)) return null;
  const verdict = judged.get(place)?.allowed ?? locationVerdict(place, settings.allowedLocations);
  return verdict === 'not-allowed' ? `${place} (${WORK_TYPE_NAME[type]})` : null;
}

function companyValue(card: Element, settings: CoverSettings): string | null {
  const company = companyOf(card);
  return company && matchesBlacklistedCompany(company, settings.blacklistedCompanies)
    ? company
    : null;
}

// A card sent itself is no copy: its own key is in the store.
function duplicateCover(card: Element, copies: SentCopies): Cover | null {
  const key = cardKeyOf(card);
  if (!key || !copies.keys.has(key) || isSent(card, copies.sent)) return null;
  return { reason: CoverReason.duplicate, text: 'Duplicate?' };
}

// A blacklisted company is never worth a look, and a copy's first card was already judged;
// a work type or place can change. Those follow the classifier's gate order.
function coverOf(
  card: Element,
  settings: CoverSettings,
  judged: JudgedPlaces,
  copies: SentCopies,
): Cover | null {
  return (
    coverFor(CoverReason.company, companyValue(card, settings)) ??
    duplicateCover(card, copies) ??
    coverFor(CoverReason.workType, workTypeValue(card, settings)) ??
    coverFor(CoverReason.location, excludedPlaceValue(card, settings, judged)) ??
    coverFor(CoverReason.location, notAllowedPlaceValue(card, settings, judged))
  );
}

// No <p> inside: the card is read by counting its paragraphs.
function createCover(doc: Document, { reason, text }: Cover): HTMLElement {
  const cover = doc.createElement('div');
  cover.className = COVER_CLASS;
  cover.dataset.reason = reason;
  const label = doc.createElement('span');
  label.textContent = text;
  cover.append(label);
  return cover;
}

/**
 * Covers each card the settings would drop and uncovers the rest. It writes only on
 * a change: the observer that calls this sees its writes and would call it again.
 */
export function showBlocked(
  doc: Document,
  settings: CoverSettings,
  judged: JudgedPlaces = NONE_JUDGED,
  copies: SentCopies = NO_COPIES,
): void {
  for (const card of findCards(doc)) {
    const wanted = coverOf(card, settings, judged, copies);
    const cover = card.querySelector(`:scope > .${COVER_CLASS}`);
    // The text names its reason, so equal text means an equal cover.
    if ((cover?.textContent ?? null) === (wanted?.text ?? null)) continue;
    cover?.remove();
    if (wanted) card.append(createCover(doc, wanted));
  }
}
