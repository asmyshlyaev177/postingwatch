import { focusManager, QueryClient } from '@tanstack/react-query';

/** On screen and holding the input focus; a tab left visible beside a terminal is not focused. */
const isWindowFocused = (): boolean =>
  document.visibilityState === 'visible' && document.hasFocus();

/**
 * TanStack Query 5 counts `visibilitychange` alone, and a tab on screen beside a terminal on
 * a tiling WM never turns hidden, so coming back to it refetched nothing.
 */
export function trackWindowFocus(): void {
  focusManager.setEventListener((setFocused) => {
    const update = () => setFocused(isWindowFocused());
    // Seeded, so the first focus event after load refetches only if the focus was lost first.
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    };
  });
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // One retry: the API is on localhost, so a failure is the API being down rather
        // than a flaky network, and the list says so sooner.
        retry: 1,
        // Fresh or not: a fetch run changes site health without a job event to say so.
        refetchOnWindowFocus: 'always',
      },
    },
  });
}
