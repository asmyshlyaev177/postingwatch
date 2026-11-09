import { useEffect, useMemo, useRef, useState } from 'react';
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useInView } from 'react-intersection-observer';
import {
  fetchCounts,
  fetchHandlerHealth,
  fetchHealth,
  fetchJob,
  fetchJobs,
  fetchSiteHealth,
  subscribe,
} from '../api';
import type { Job, JobEvent } from '../api';
import { applyEvent, eventJobId, FILTER_SPEC, type JobChange, type JobPages } from '../list';
import type { Filter } from './useDashboardState';

/** A burst of pushed events settles before the tab labels are asked for again. */
const COUNTS_DEBOUNCE_MS = 300;
/** The stream keeps the list current, so a refetch is only for what it missed. */
const STALE_MS = 30_000;

export interface JobQuery {
  filter: Filter;
  q: string;
  /** The window in days; left out, the API applies MAX_AGE_DAYS, and 0 means no window. */
  days?: number;
}

const jobsKey = ({ filter, q, days }: JobQuery) => ['jobs', filter, q, days] as const;
const countsKey = (q: string, days?: number) => ['counts', q, days] as const;
export const jobKey = (id: number) => ['job', id] as const;
/** Every query an event on the stream refreshes; the settings form is not among them. */
const STREAMED_KEYS = [
  ['jobs'],
  ['job'],
  ['counts'],
  ['site-health'],
  ['handler-health'],
  ['health'],
];

/**
 * The job list, paged on the id of its oldest row. Returns a `sentinelRef` to
 * put at the end of the list: the next page loads while it is in view.
 */
export function useJobList(query: JobQuery) {
  const { filter, q, days } = query;
  const jobs = useInfiniteQuery({
    queryKey: jobsKey(query),
    queryFn: ({ pageParam }) => fetchJobs({ ...FILTER_SPEC[filter], q, days, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => lastPage.next ?? undefined,
    staleTime: STALE_MS,
  });

  const { fetchNextPage, hasNextPage, isFetchingNextPage } = jobs;
  const { ref: sentinelRef, inView } = useInView();
  // `pageCount` is what keeps this going: a fetch quick enough to flip
  // isFetchingNextPage inside one batch changes nothing else here, and it stops.
  const pageCount = jobs.data?.pages.length ?? 0;
  useEffect(() => {
    if (inView && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [inView, hasNextPage, isFetchingNextPage, fetchNextPage, pageCount]);

  // One array per page change, not per render: the table is measured again when it changes.
  const items: Job[] = useMemo(
    () => jobs.data?.pages.flatMap((page) => page.items) ?? [],
    [jobs.data],
  );
  return {
    items,
    sentinelRef,
    hasNextPage,
    isLoading: jobs.isPending,
    error: jobs.error,
  };
}

/** One job with the facts it was submitted with; null once it is off the record. */
export function useJob(id: number) {
  return useQuery({ queryKey: jobKey(id), queryFn: () => fetchJob(id) });
}

/** What each tab holds under the same window and search as the list. */
export function useJobCounts(q: string, days?: number) {
  // The labels are advisory; the list itself reports its errors.
  return useQuery({ queryKey: countsKey(q, days), queryFn: () => fetchCounts({ q, days }) }).data;
}

// The API is on localhost, so asking every second while it starts costs nothing.
const STARTING_POLL_MS = 1_000;
const HEALTH_QUERY = {
  queryKey: ['health'],
  queryFn: () => fetchHealth(),
  staleTime: Infinity,
  // A retry waits a second, and longer while the window lacks the focus, with the page still blank.
  retry: false,
} as const;

/** Health is advisory too — a failure must never break the dashboard. Undefined while the API starts. */
export function useHealth() {
  return useQuery({ ...HEALTH_QUERY, select: (h) => (h.starting ? undefined : h) }).data;
}

type ApiReadiness = 'unknown' | 'starting' | 'ready';

/** Unknown until the API's first answer, starting until its store is ready (asking again meanwhile),
 *  and ready once health fails, since it is advisory and each page shows its own errors. */
function useApiReadiness(): ApiReadiness {
  const {
    data: isStarting,
    isPending,
    isError,
  } = useQuery({
    ...HEALTH_QUERY,
    select: (h) => h.starting,
    refetchInterval: (query) =>
      query.state.data?.starting && query.state.status === 'success' ? STARTING_POLL_MS : false,
    // The tab often sits on screen beside the terminal that restarted the API, which is not focus.
    refetchIntervalInBackground: true,
  });
  if (isError) return 'ready';
  if (isStarting) return 'starting';
  return isPending ? 'unknown' : 'ready';
}

/** Whether the API is starting, and whether the pages may mount: from its first ready answer, then kept
 *  mounted under the cover through a restart; every query is refetched once it is ready again. */
export function useStartingGate(): { isStarting: boolean; canMountPages: boolean } {
  const readiness = useApiReadiness();
  const queryClient = useQueryClient();
  const [hasBeenReady, setHasBeenReady] = useState(false);
  const wasStarting = useRef(false);
  useEffect(() => {
    if (readiness === 'starting') wasStarting.current = true;
    if (readiness !== 'ready') return;
    setHasBeenReady(true);
    if (wasStarting.current) void queryClient.invalidateQueries();
    wasStarting.current = false;
  }, [readiness, queryClient]);
  return {
    isStarting: readiness === 'starting',
    canMountPages: hasBeenReady || readiness === 'ready',
  };
}

/** Every site's report under a window; the stream refreshes it as postings settle. */
export function useSiteHealth(days?: number) {
  return useQuery({
    queryKey: ['site-health', days] as const,
    queryFn: () => fetchSiteHealth(days),
    staleTime: STALE_MS,
  });
}

/** The handlers whose fields stopped parsing, refreshed beside the site report. */
export function useHandlerHealth() {
  return useQuery({
    queryKey: ['handler-health'],
    queryFn: fetchHandlerHealth,
    staleTime: STALE_MS,
  });
}

/** Every cached list the event belongs in, patched where it sits. */
function patchLists(client: QueryClient, event: JobChange, q: string): void {
  const lists = client.getQueryCache().findAll({ queryKey: ['jobs'] });
  for (const { queryKey } of lists) {
    const [, filter] = queryKey as ReturnType<typeof jobsKey>;
    client.setQueryData<JobPages>(queryKey, (data) =>
      data ? applyEvent(data, event, filter, q.length > 0) : data,
    );
  }
}

/** Applies pushed job events to the cache for as long as the dashboard is open. */
export function useJobStream(q: string): void {
  const client = useQueryClient();
  // The stream is opened once; what a late event is applied against is the
  // search on screen, not the one this effect was set up with.
  const search = useRef(q);
  search.current = q;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onEvent = (event: JobEvent) => {
      // Not a row: the model went down or came back, which the health query reports.
      if (event.type === 'model') {
        void client.invalidateQueries({ queryKey: ['health'] });
        return;
      }
      patchLists(client, event, search.current);
      // An event carries the row, not the facts beside it, so an open job's page fetches itself again.
      void client.invalidateQueries({ queryKey: jobKey(eventJobId(event)) });
      clearTimeout(timer);
      // Site and handler health wait for the run's end instead (useFetchRun).
      timer = setTimeout(() => {
        void client.invalidateQueries({ queryKey: ['counts'] });
      }, COUNTS_DEBOUNCE_MS);
    };
    // Health is read on every opening: the model may have gone down while nothing listened,
    // on the settings page. A reopening missed whatever was pushed while the API was away.
    const onOpen = (isReopen: boolean) => {
      for (const queryKey of isReopen ? STREAMED_KEYS : [['health']]) {
        void client.invalidateQueries({ queryKey });
      }
    };
    const close = subscribe(onEvent, onOpen);
    return () => {
      clearTimeout(timer);
      close();
    };
  }, [client]);
}
