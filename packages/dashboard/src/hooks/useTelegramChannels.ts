import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchTelegramChannels, startTelegramDiscovery } from '../api';

const TELEGRAM_KEY = ['telegram-channels'] as const;
/** A discovery reports nothing else, so it is polled while it runs. */
const POLL_MS = 1500;

/** The channels the last discovery scored and the run's state, polled while a run goes. */
export function useTelegramChannels() {
  return useQuery({
    queryKey: TELEGRAM_KEY,
    queryFn: fetchTelegramChannels,
    refetchInterval: (query) => (query.state.data?.discovery.state === 'running' ? POLL_MS : false),
    // The poll runs while the form sits behind another window too: a run takes minutes.
    refetchIntervalInBackground: true,
  });
}

export function useStartDiscovery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: startTelegramDiscovery,
    onSuccess: (view) => queryClient.setQueryData(TELEGRAM_KEY, view),
  });
}
