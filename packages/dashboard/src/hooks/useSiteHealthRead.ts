import { useCallback, useEffect, useState } from 'react';
import type { HandlerDrift, ParsedField, SiteProblem, SiteReport } from '../api';
import type { Range } from './useDashboardState';

const READ_KEY = 'postingwatch:site-health-read';

/** The percent each problem was marked read at, keyed by `markOf` or `driftMarkOf`. */
type ReadMarks = Record<string, number>;
/** Per window: one site reads at different shares over three days and over a month. */
type ReadState = Partial<Record<Range, ReadMarks>>;

// Site names are hostnames, which never hold a space.
const markOf = (site: string, problem: SiteProblem): string => `${site} ${problem}`;
// The leading word keeps a handler's marks apart from a site's.
const driftMarkOf = (handler: string, field: ParsedField): string => `handler ${handler} ${field}`;

/** The whole percent the badge shows. A listing problem has no share, so it never reads worse. */
export const percentOf = (site: SiteReport, problem: SiteProblem): number =>
  Math.round((site.shares[problem] ?? 0) * 100);

/** Every mark the reports raise, at the percent each shows; drift has no share, as a listing problem. */
const flagsOf = (sites: SiteReport[], drifts: HandlerDrift[]): ReadMarks =>
  Object.fromEntries([
    ...sites.flatMap((s) => s.problems.map((p) => [markOf(s.site, p), percentOf(s, p)])),
    ...drifts.flatMap((h) => h.fields.map((f) => [driftMarkOf(h.handler, f.field), 0])),
  ]);

/** The marks the reports still raise. */
const stillFlagged = (marks: ReadMarks, flags: ReadMarks): ReadMarks =>
  Object.fromEntries(Object.entries(marks).filter(([mark]) => Object.hasOwn(flags, mark)));

function loadRead(): ReadState {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(READ_KEY) ?? '{}');
    return typeof stored === 'object' && stored !== null ? (stored as ReadState) : {};
  } catch {
    return {};
  }
}

/** This browser's read marks on one window's report; the server never sees them. */
export function useSiteHealthRead(
  range: Range,
  sites: SiteReport[] | undefined,
  drifts: HandlerDrift[] | undefined,
) {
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

  // A cleared problem loses its mark, so if it comes back it warns at any share. Both
  // reports must be in: a failed drift request would otherwise unread every drift.
  useEffect(() => {
    if (!sites || !drifts || !marks) return;
    const kept = stillFlagged(marks, flagsOf(sites, drifts));
    if (Object.keys(kept).length < Object.keys(marks).length) save({ ...state, [range]: kept });
  }, [sites, drifts, marks, state, range, save]);

  const readAt = (site: SiteReport, problem: SiteProblem): number | undefined =>
    marks?.[markOf(site.site, problem)];

  /** New since the window was marked read, or past the percent it was read at. */
  const unreadOf = (site: SiteReport): SiteProblem[] =>
    site.problems.filter((p) => {
      const at = readAt(site, p);
      return at === undefined || percentOf(site, p) > at;
    });

  /** Unread until marked; a growing streak is the same breakage, so it stays read. */
  const isDriftUnread = (handler: string, field: ParsedField): boolean =>
    marks?.[driftMarkOf(handler, field)] === undefined;

  const markRead = () => {
    if (sites) save({ ...state, [range]: flagsOf(sites, drifts ?? []) });
  };

  return { readAt, unreadOf, isDriftUnread, markRead };
}
