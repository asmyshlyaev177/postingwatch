import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { BROWSER_VIEW_URL } from '@postingwatch/core/browser-view';
import { startBrowserContainer } from '../api';
import { JOBS_PATH } from '../routes';

// Docker's daemon takes a few seconds to come up after it is started, so a short wait finds it soon.
export const BROWSER_START_RETRY_MS = 3000;

const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The Browser link's tab: runs the container, asking again until it starts, then becomes its view. */
export function BrowserStartPage() {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // StrictMode's second run asks again in development; the API joins parallel starts into one.
    let isCancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (): void => {
      startBrowserContainer().then(
        () => {
          if (!isCancelled) window.location.replace(BROWSER_VIEW_URL);
        },
        (err: unknown) => {
          if (isCancelled) return;
          setError(describeError(err));
          retryTimer = setTimeout(attempt, BROWSER_START_RETRY_MS);
        },
      );
    };
    attempt();
    return () => {
      isCancelled = true;
      clearTimeout(retryTimer);
    };
  }, []);

  return (
    <main className="mx-auto w-full max-w-2xl space-y-3 px-4 py-8 sm:px-6">
      <p role="status" aria-live="polite" className="text-muted-foreground">
        {error === null
          ? 'Starting the browser…'
          : 'Waiting for the browser to start, trying again…'}
      </p>
      {error !== null && <p className="text-sm text-destructive">{error}</p>}
      <Link to={JOBS_PATH} className="text-xs text-muted-foreground hover:text-foreground">
        Back to the list
      </Link>
    </main>
  );
}
