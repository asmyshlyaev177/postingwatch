// No imports: the dashboard and the extension both bundle this file.

/** `source` of every message the dashboard page posts to the extension's bridge script. */
export const DASHBOARD_SOURCE = 'postingwatch-dashboard';
/** `source` of every message the bridge script posts back to the page. */
export const EXTENSION_SOURCE = 'postingwatch-extension';

/**
 * One row's tab: LinkedIn closed (dropped on the work type read), kept, or kept unread; another
 * board only opened; skipped when the row no longer passed at its turn, so nothing opened.
 */
export type CheckOutcome =
  | { outcome: 'closed' }
  | { outcome: 'kept' }
  | { outcome: 'unread' }
  | { outcome: 'opened' }
  | { outcome: 'skipped' }
  | { outcome: 'failed'; error: string };

/** The outcomes of a LinkedIn check, the ones that loaded a page on the reader's account. */
export const LINKEDIN_OUTCOMES: ReadonlySet<CheckOutcome['outcome']> = new Set([
  'closed',
  'kept',
  'unread',
]);

export type PageMessage =
  | { source: typeof DASHBOARD_SOURCE; type: 'ping' }
  | { source: typeof DASHBOARD_SOURCE; type: 'check-job'; requestId: string; jobId: number };

export type BridgeMessage =
  | { source: typeof EXTENSION_SOURCE; type: 'ready' }
  // The extension is installed, but its API URL names another origin than this page's.
  | { source: typeof EXTENSION_SOURCE; type: 'refused' }
  | {
      source: typeof EXTENSION_SOURCE;
      type: 'check-result';
      requestId: string;
      result: CheckOutcome;
    };
