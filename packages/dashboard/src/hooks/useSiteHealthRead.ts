import { useCallback, useEffect, useState } from 'react';
import type { SiteProblem, SiteReport } from '../api';
import type { Range } from './useDashboardState';

const READ_KEY = 'jobbot:site-health-read';

/** The percent each problem was marked read at, keyed by `markOf`. */
type ReadMarks = Record<string, number>;
/** Per window: one site reads at different shares over three days and over a month. */
type ReadState = Partial<Record<Range, ReadMarks>>;

// Site names are hostnames, which never hold a space.
const markOf = (site: string, problem: SiteProblem): string => `${site} ${problem}`;

/** The whole percent the badge shows. A listing problem has no share, so it never reads worse. */
export const percentOf = (site: SiteReport, problem: SiteProblem): number =>
  Math.round((site.shares[problem] ?? 0) * 100);

const marksOf = (sites: SiteReport[]): ReadMarks =>
  Object.fromEntries(
    sites.flatMap((s) => s.problems.map((p) => [markOf(s.site, p), percentOf(s, p)])),
  );

/** The marks whose problem the report still flags. */
function stillFlagged(marks: ReadMarks, sites: SiteReport[]): ReadMarks {
  const flagged = new Set(sites.flatMap((s) => s.problems.map((p) => markOf(s.site, p))));
  return Object.fromEntries(Object.entries(marks).filter(([mark]) => flagged.has(mark)));
}

function loadRead(): ReadState {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(READ_KEY) ?? '{}');
    return typeof stored === 'object' && stored !== null ? (stored as ReadState) : {};
  } catch {
    return {};
  }
}

/** This browser's read marks on one window's report; the server never sees them. */
export function useSiteHealthRead(range: Range, sites: SiteReport[] | undefined) {
  const [state, setState] = useState<ReadState>(loadRead);
  const marks = state[range];

  const save = useCallback((next: ReadState) => {
    try {
      localStorage.setItem(READ_KEY, JSON.stringify(next));
    } catch {
      // storage full or blocked: the marks hold until a reload
    }
    setState(next);
  }, []);

  // A cleared problem loses its mark, so if it comes back it warns at any share.
  useEffect(() => {
    if (!sites || !marks) return;
    const kept = stillFlagged(marks, sites);
    if (Object.keys(kept).length < Object.keys(marks).length) save({ ...state, [range]: kept });
  }, [sites, marks, state, range, save]);

  const readAt = (site: SiteReport, problem: SiteProblem): number | undefined =>
    marks?.[markOf(site.site, problem)];

  /** New since the window was marked read, or past the percent it was read at. */
  const unreadOf = (site: SiteReport): SiteProblem[] =>
    site.problems.filter((p) => {
      const at = readAt(site, p);
      return at === undefined || percentOf(site, p) > at;
    });

  const markRead = () => {
    if (sites) save({ ...state, [range]: marksOf(sites) });
  };

  return { readAt, unreadOf, markRead };
}
