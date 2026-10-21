// Imports nothing: the settings schema and the dashboard's duration field both read it.

/** Most runs take 7-15 min (measured 2026-10-20), so a shorter interval would mostly skip. */
export const MIN_FETCH_EVERY_MINUTES = 15;
export const MAX_FETCH_EVERY_MINUTES = 24 * 60;
export const DEFAULT_FETCH_EVERY_MINUTES = 60;

/** Whole minutes in range. A hand-typed huge value must not reach a timer: past 2^31 ms one
 *  fires at once. */
export function toFetchEveryMinutes(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_FETCH_EVERY_MINUTES;
  return Math.min(MAX_FETCH_EVERY_MINUTES, Math.max(MIN_FETCH_EVERY_MINUTES, Math.round(raw)));
}
