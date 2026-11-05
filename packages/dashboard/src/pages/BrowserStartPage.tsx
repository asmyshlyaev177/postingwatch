import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { BROWSER_VIEW_URL } from '@postingwatch/core/browser-view';
import { startBrowserContainer } from '../api';
import { Button } from '../components/ui/button';
import { JOBS_PATH } from '../routes';

const describeError = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The Browser link's tab: runs the container, then becomes its view, so the tab never opens on a refused port. */
export function BrowserStartPage() {
  const [error, setError] = useState<string | null>(null);
  const hasRequested = useRef(false);

  const start = useCallback(() => {
    setError(null);
    startBrowserContainer().then(
      () => window.location.replace(BROWSER_VIEW_URL),
      (err: unknown) => setError(describeError(err)),
    );
  }, []);

  useEffect(() => {
    // StrictMode runs effects twice in development, and the start is a docker run, not a read.
    if (hasRequested.current) return;
    hasRequested.current = true;
    start();
  }, [start]);

  return (
    <main className="mx-auto w-full max-w-2xl space-y-3 px-4 py-8 sm:px-6">
      {error === null ? (
        <p role="status" aria-live="polite" className="text-muted-foreground">
          Starting the browser…
        </p>
      ) : (
        <>
          <p role="alert" className="text-destructive">
            {error}
          </p>
          <div className="flex items-center gap-3">
            <Button size="sm" onClick={start}>
              Retry
            </Button>
            <Link to={JOBS_PATH} className="text-xs text-muted-foreground hover:text-foreground">
              Back to the list
            </Link>
          </div>
        </>
      )}
    </main>
  );
}
