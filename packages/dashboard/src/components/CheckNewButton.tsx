import { daysOf, useDashboardState } from '../hooks/useDashboardState';
import { doneOf, useCheckNew, type CheckRun, type Outcome } from '../hooks/useCheckNew';
import { useExtensionState, type ExtensionState } from '../lib/extension-bridge';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { DisabledButton } from './DisabledButton';

// "not read", never "unread": the list's read marks own that word. The order is the summary's.
const OUTCOME_WORDS: Record<Outcome, string> = {
  kept: 'kept open',
  closed: 'closed',
  unread: 'not read',
  opened: 'opened',
  skipped: 'skipped',
  failed: 'failed',
};

const CHECK_NEW_PURPOSE =
  "Open and check new postings: LinkedIn tabs that don't match your work types close by themselves.";

// Led by what the button does, so a disabled one still explains itself.
const reasonOf = (state: Exclude<ExtensionState, 'ready'>): string =>
  ({
    detecting: CHECK_NEW_PURPOSE,
    missing: `${CHECK_NEW_PURPOSE} Needs the PostingWatch extension in this browser.`,
    refused: `${CHECK_NEW_PURPOSE} The extension's API URL is set to another address; set it to ${location.origin} in the extension's popup.`,
  })[state];

/** "Checked 12: 5 kept open, 4 closed, 3 failed: <error>", counts adding up to the rows handled. */
function summaryOf(run: Extract<CheckRun, { phase: 'finished' }>): string {
  if (run.total === 0) return 'Nothing new';
  const head = run.isStopped
    ? `Stopped after ${doneOf(run)} of ${run.total}`
    : `Checked ${doneOf(run)}`;
  const parts = (Object.keys(OUTCOME_WORDS) as Outcome[])
    .filter((outcome) => run.counts[outcome] > 0)
    .map((outcome) => `${run.counts[outcome]} ${OUTCOME_WORDS[outcome]}`);
  // Failed is the last part, so the error reads as its reason.
  const error = run.counts.failed > 0 && run.lastError ? `: ${run.lastError}` : '';
  return parts.length > 0 ? `${head}: ${parts.join(', ')}${error}` : head;
}

function statusOf(run: CheckRun): string {
  switch (run.phase) {
    case 'idle':
      return '';
    case 'listing':
      return 'Checking…';
    case 'confirming':
      return `Open ${run.rows.length} tabs?`;
    case 'running':
      return `Checking ${doneOf(run) + 1} of ${run.total}…`;
    case 'finished':
      return summaryOf(run);
    case 'error':
      return `Check New failed: ${run.message}`;
  }
}

const isBusy = (run: CheckRun) =>
  run.phase === 'listing' || run.phase === 'confirming' || run.phase === 'running';

function SmallButton(props: { onClick: () => void; children: string; title?: string }) {
  return <Button size="sm" variant="ghost" className="text-muted-foreground" {...props} />;
}

/** Opens each unread Sent row in a background tab through the extension, closing what LinkedIn drops. */
export function CheckNewButton() {
  const { range } = useDashboardState().state;
  const extension = useExtensionState();
  const { run, start, confirm, cancel, stop } = useCheckNew(daysOf(range, ''));

  // Hidden on phones: a phone browser cannot run the extension, and the header has no room.
  const wrapper = 'flex min-w-0 items-center gap-2 max-sm:hidden';
  if (extension !== 'ready')
    return (
      <div className={wrapper}>
        <DisabledButton reason={reasonOf(extension)}>Check New</DisabledButton>
      </div>
    );
  return (
    <div className={wrapper}>
      {/* Gone while busy, so a double-click's second click lands on the label, never on Stop. */}
      {!isBusy(run) && (
        <SmallButton onClick={() => void start()} title={CHECK_NEW_PURPOSE}>
          Check New
        </SmallButton>
      )}
      {/* Mounted while idle too: a live region announces changes only once it is in the page. */}
      <span
        aria-live="polite"
        title={statusOf(run)}
        className={cn(
          'truncate text-xs text-muted-foreground',
          isBusy(run) ? 'shrink-0' : 'min-w-0',
        )}
      >
        {statusOf(run)}
      </span>
      {run.phase === 'confirming' && (
        <>
          <SmallButton onClick={confirm}>Open</SmallButton>
          <SmallButton onClick={cancel}>Cancel</SmallButton>
        </>
      )}
      {run.phase === 'running' && <SmallButton onClick={stop}>Stop</SmallButton>}
    </div>
  );
}
