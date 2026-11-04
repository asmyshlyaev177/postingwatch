import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { startFetchRun, stopFetchRun, subscribeRun } from '../api';
import type { FetchRunState, RunCursor } from '../api';

const NO_RUN: FetchRunState = {
  runId: null,
  outcome: null,
  startedAt: null,
  endedAt: null,
  exitCode: null,
  from: 0,
  lines: [],
};

/** One fetch run, streamed from `/api/fetch/log`. The log is held here
 *  rather than in the query cache, which a moving cursor would keep invalidating. */
export function useFetchRun() {
  const queryClient = useQueryClient();
  const [state, setState] = useState<FetchRunState>(NO_RUN);
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const at = useRef<RunCursor>({ runId: null, since: 0 });

  const apply = useCallback((next: FetchRunState) => {
    setState(next);
    setError(null);

    const held = at.current;
    at.current = { runId: next.runId, since: next.from + next.lines.length };

    // A new run replaces the log rather than extending it. The API answers a
    // cursor from an older run at 0, so this frame is that run's whole head.
    if (held.runId !== next.runId) {
      setLines(next.lines);
      return;
    }
    // Run and Stop answer the log from the cursor too, so the stream can repeat what one
    // carried. Dropping what is held makes a frame safe to reapply.
    const fresh = next.lines.slice(Math.max(0, held.since - next.from));
    if (fresh.length > 0) setLines((current) => [...current, ...fresh]);
  }, []);

  // One stream for as long as the dashboard is open: it opens with whatever is
  // already in flight, including a run started from a terminal, and reopens from what is held.
  useEffect(() => subscribeRun(() => at.current, apply), [apply]);

  // Site health is read again when a run ends, not at every job event: each read walks every posting in the
  // window, and the reads during one run took 34 of the API's 85 CPU-seconds (2026-11-04).
  const wasRunning = useRef(false);
  useEffect(() => {
    const isRunning = state.outcome === 'running';
    if (wasRunning.current && !isRunning) {
      void queryClient.invalidateQueries({ queryKey: ['site-health'] });
      void queryClient.invalidateQueries({ queryKey: ['handler-health'] });
    }
    wasRunning.current = isRunning;
  }, [state.outcome, queryClient]);

  const call = useCallback(
    async (request: (at: RunCursor) => Promise<FetchRunState>) => {
      try {
        apply(await request(at.current));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [apply],
  );

  return {
    state,
    lines,
    error,
    running: state.outcome === 'running',
    start: useCallback(() => void call(startFetchRun), [call]),
    stop: useCallback(() => void call(stopFetchRun), [call]),
  };
}
