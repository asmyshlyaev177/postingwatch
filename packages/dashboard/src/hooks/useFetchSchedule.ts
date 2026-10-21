import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getFetchSchedule, putFetchSchedule } from '../api';
import type { FetchRunState, FetchScheduleUpdate } from '../api';

const SCHEDULE_KEY = ['fetch-schedule'] as const;
/** The next run is shown to the minute, and a tick moves it on without telling the dashboard. */
const REFETCH_MS = 60_000;

/** The API's own fetch schedule, and the one PUT the interval field and the play/pause button share. */
export function useFetchSchedule(outcome: FetchRunState['outcome']) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: SCHEDULE_KEY,
    queryFn: getFetchSchedule,
    refetchInterval: REFETCH_MS,
  });

  // A run starting or ending may be a tick, which moved the next run on. Not on mount: the
  // query is already on its way then.
  const seenOutcome = useRef(outcome);
  useEffect(() => {
    if (seenOutcome.current === outcome) return;
    seenOutcome.current = outcome;
    void queryClient.invalidateQueries({ queryKey: SCHEDULE_KEY });
  }, [outcome, queryClient]);

  const save = useMutation({
    mutationFn: (update: FetchScheduleUpdate) => putFetchSchedule(update),
    onSuccess: (saved) => queryClient.setQueryData(SCHEDULE_KEY, saved),
  });

  return { schedule: query.data, save };
}
