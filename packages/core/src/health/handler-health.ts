import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/**
 * Whether each registered handler still finds the fields it parses. A board's
 * markup change leaves its pages loading and a field missing, page after page.
 * The rule and the backtest behind its numbers are in ./CLAUDE.md.
 */

/** The facts a handler parses that a markup change drops without an error. */
export const PARSED_FIELDS = ['company', 'posted', 'description', 'workType', 'location'] as const;
export type ParsedField = (typeof PARSED_FIELDS)[number];

export interface FieldHealth {
  /** The handler declares the field on every posting page of its board. */
  required?: boolean;
  /** Loaded pages before the current miss streak and how many had the field, recent ones weighed most. */
  pages: number;
  found: number;
  /** Loaded pages in a row without the field, and the fetch runs they came from. */
  missed: number;
  missedRuns: number;
  /** ISO time of the run the miss streak began in. */
  missedSince?: string;
  /** ISO time of the last run that found the field. */
  lastFoundAt?: string;
}

export type HandlerHealthState = Record<string, Partial<Record<ParsedField, FieldHealth>>>;

const LISTED_BY = ' via ';

/** The record a page counts toward: its handler's, or its handler's under another handler's listing,
 *  whose postings differ in kind (Google's sweep found onsite Indeed postings, with no work type). */
export const healthKeyOf = (handler: string, listedBy?: string): string =>
  listedBy ? `${handler}${LISTED_BY}${listedBy}` : handler;

/** The handlers a record depends on, both of which must still be registered. */
export const handlersOfKey = (key: string): string[] => key.split(LISTED_BY);

// In the backtest 5 also flagged a weworkremotely batch without dates, and 12 missed
// workatastartup's two-day breakage.
const MIN_MISSED_PAGES = 8;
// One run's pages can all be one employer's template, or a batch of closed postings.
const MIN_MISSED_RUNS = 2;
// An optional field's streak must be a 1-in-10,000 chance at its own hit rate. In the 2026-11-24
// replay 1 in 1,000 flagged a wellfound batch without the policy field; 1 in 1,000,000 missed arc's dates.
const CHANCE = 0.0001;
// An optional field's hit rate is read only past this many pages.
const MIN_HISTORY_PAGES = 20;

/** The misses in a row that flag a field: more where the field is often absent anyway. */
export function missLimit(f: FieldHealth): number {
  if (f.required) return MIN_MISSED_PAGES;
  if (f.pages < MIN_HISTORY_PAGES || f.found === 0) return Infinity;
  const missRate = 1 - f.found / f.pages;
  if (missRate <= 0) return MIN_MISSED_PAGES;
  return Math.max(MIN_MISSED_PAGES, Math.ceil(Math.log(CHANCE) / Math.log(missRate)));
}

/** The share of pages before the streak that had the field; null with no pages before it. */
export const hitRateOf = (f: FieldHealth): number | null =>
  f.pages > 0 ? f.found / f.pages : null;

export const isDrifted = (f: FieldHealth): boolean =>
  f.missedRuns >= MIN_MISSED_RUNS && f.missed >= missLimit(f);

export const handlerHealthPath = (): string => path.join(config.dataDir, 'handler-health.json');

export function loadHandlerHealth(): HandlerHealthState {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(handlerHealthPath(), 'utf8'));
    return raw && typeof raw === 'object' ? (raw as HandlerHealthState) : {};
  } catch {
    return {}; // absent or corrupt — start clean
  }
}

export interface FieldDrift {
  field: ParsedField;
  required: boolean;
  missed: number;
  missedRuns: number;
  /** When the miss streak began. */
  since: string;
  lastFoundAt?: string;
  /** The share of pages that had the field before the streak; null with no pages before it. */
  hitRate: number | null;
}

/** One handler whose fields stopped parsing, as `/api/handler-health` names it. */
export interface HandlerDrift {
  handler: string;
  fields: FieldDrift[];
}

function fieldDrift(field: ParsedField, f: FieldHealth): FieldDrift {
  return {
    field,
    required: f.required === true,
    missed: f.missed,
    missedRuns: f.missedRuns,
    since: f.missedSince ?? '',
    lastFoundAt: f.lastFoundAt,
    hitRate: hitRateOf(f),
  };
}

/** The handlers with a drifted field, by name; each one's fields in PARSED_FIELDS order. */
export function driftedHandlers(state: HandlerHealthState): HandlerDrift[] {
  return Object.keys(state)
    .sort()
    .map((handler) => ({
      handler,
      fields: PARSED_FIELDS.flatMap((field) => {
        const f = state[handler][field];
        return f && isDrifted(f) ? [fieldDrift(field, f)] : [];
      }),
    }))
    .filter((h) => h.fields.length > 0);
}
