import { useUrlState } from 'state-in-url/react-router';

export type Filter = 'all' | 'sent' | 'geo' | 'dropped' | 'pending' | 'ghost';
/** How far back a view goes: the classifier's own window (MAX_AGE_DAYS), a week, a month, or everything. */
export type Range = 'recent' | 'week' | 'month' | 'all';

type DashboardState = { filter: Filter; search: string; range: Range };

// state-in-url reads only the keys named here, so a bookmark with a dropped key (`?fresh=15`) still loads.
const DASHBOARD_STATE: DashboardState = {
  // Opens on what passed: the jobs worth acting on. The other tabs are for
  // checking the classifier, not for reading the morning's results.
  filter: 'sent',
  search: '',
  range: 'recent',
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

/** `replace`, so a filter change leaves no history entry: Back from the settings
 *  page returns to the list, not through every search the reader typed. */
export function useDashboardState() {
  const { urlState, setUrl } = useUrlState(DASHBOARD_STATE, { replace: true });
  return { state: urlState, updateUrl: setUrl };
}
