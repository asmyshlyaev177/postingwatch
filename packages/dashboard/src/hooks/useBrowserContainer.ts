import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchBrowserContainer, rebuildBrowserContainer } from '../api';
import type { BrowserContainerStatus } from '../api';

export const BROWSER_CONTAINER_KEY = ['browser-container'] as const;
/** The check and the build report nothing else, so they are polled while they run. */
const POLL_MS = 1500;
const RUNNING: ReadonlySet<BrowserContainerStatus['state']> = new Set(['checking', 'building']);

/** The browser container's check and build, polled while either runs. */
export function useBrowserContainer() {
  return useQuery({
    queryKey: BROWSER_CONTAINER_KEY,
    queryFn: fetchBrowserContainer,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state && RUNNING.has(state) ? POLL_MS : false;
    },
  });
}

/** Checks the machine again and builds if it can; the answer replaces the cached status. */
export function useRebuildBrowserContainer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: rebuildBrowserContainer,
    onSuccess: (status) => queryClient.setQueryData(BROWSER_CONTAINER_KEY, status),
  });
}
