import { useUrlState } from 'state-in-url/react-router';

export type Filter = 'all' | 'sent' | 'geo' | 'dropped' | 'pending' | 'ghost';
/** How far back a view goes: the classifier's own window (MAX_AGE_DAYS), a week, a month, or everything. */
export type Range = 'recent' | 'week' | 'month' | 'all';
/** How young a row has to be to read as new, in minutes. */
export type FreshWindow = (typeof FRESH_WINDOWS)[number];

export const FRESH_WINDOWS = [5, 10, 15, 30, 60] as const;
export const DEFAULT_FRESH: FreshWindow = 15;

type DashboardState = { filter: Filter; search: string; range: Range; fresh: FreshWindow };

const DASHBOARD_STATE: DashboardState = {
  // Opens on what passed: the jobs worth acting on. The other tabs are for
  // checking the classifier, not for reading the morning's results.
  filter: 'sent',
  search: '',
  range: 'recent',
  fresh: DEFAULT_FRESH,
};

/** The `days` each range asks the API for; `recent` leaves it to the API's MAX_AGE_DAYS. */
export const DAYS_OF_RANGE: Record<Range, number | undefined> = {
  recent: undefined,
  week: 7,
  month: 30,
  all: 0,
};

export const isRange = (value: string): value is Range => value in DAYS_OF_RANGE;

/** A search covers every job: a posting sent again keeps the date it was first stored under. */
export const daysOf = (range: Range, q: string): number | undefined =>
  q ? DAYS_OF_RANGE.all : DAYS_OF_RANGE[range];

/** The URL is a trust boundary: anyone can type `?fresh=9999`. */
export const isFreshWindow = (value: unknown): value is FreshWindow =>
  FRESH_WINDOWS.includes(value as FreshWindow);

/** One definition of the clamp, for everything reading the window off the URL. */
export const freshWindowOf = (state: DashboardState): FreshWindow =>
  isFreshWindow(state.fresh) ? state.fresh : DEFAULT_FRESH;

/** `replace`, so a filter change leaves no history entry: Back from the settings
 *  page returns to the list, not through every search the reader typed. */
export function useDashboardState() {
  const { urlState, setUrl } = useUrlState(DASHBOARD_STATE, { replace: true });
  return { state: urlState, updateUrl: setUrl };
}
