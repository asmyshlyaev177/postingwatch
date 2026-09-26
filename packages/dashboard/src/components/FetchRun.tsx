import { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Search, Square, X } from 'lucide-react';
import type { FetchRunState } from '../api';
import { useFetchRun } from '../hooks/useFetchRun';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Input } from './ui/input';

/** Following the tail is only wanted while the reader is already at it. */
const AT_BOTTOM_PX = 40;

type Outcome = FetchRunState['outcome'];
type Ended = Exclude<NonNullable<Outcome>, 'running'>;

/** How a run ended, in a word short enough for the status's one width. */
const ENDED_AS: Record<Ended, string> = { finished: 'done', stopped: 'canceled', failed: 'failed' };

/** How long a run has been going, at the granularity anyone reads it at. */
function elapsedOf(startedAt: number, now: number): string {
  const secs = Math.max(0, Math.round((now - startedAt) / 1000));
  return `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, '0')}s`;
}

/** Starts and stops one `pnpm fetcher` run, and shows its output as it streams in. */
export function FetchRun() {
  const { state, lines, error, running, start, stop } = useFetchRun();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  // `showModal` is what puts the panel in the browser's top layer, above the
  // list's sticky table header — which outranked it as a positioned element.
  useEffect(() => {
    const el = dialogRef.current;
    if (open && el && !el.open) el.showModal();
  }, [open]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return lines;
    return lines.filter((line) => line.toLowerCase().includes(needle));
  }, [lines, query]);

  // Follow the tail, but never yank the view away from someone who scrolled up
  // to read: a run appends for minutes.
  useEffect(() => {
    const el = logRef.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [open, shown]);

  return (
    <div className="flex min-w-0 items-center gap-2">
      {/* Log before Run, and Run and the status at one width each: the group sits at the
          header's right edge, so nothing that comes, goes or changes moves Run. */}
      {lines.length > 0 && <LogButton onOpen={() => setOpen(true)} />}
      <RunButton running={running} onStart={start} onStop={stop} />
      <RunStatus
        outcome={state.outcome}
        startedAt={state.startedAt}
        lastLine={lines.at(-1) ?? ''}
        error={error}
      />

      {open && (
        <dialog
          ref={dialogRef}
          aria-label="Fetch run output"
          onClose={() => setOpen(false)}
          // A click on the backdrop targets the dialog itself, never a child.
          onClick={(e) => {
            if (e.target === dialogRef.current) setOpen(false);
          }}
          // Full height from the start, so the panel does not grow as a run streams in.
          // `open:flex`, because a display set on a closed dialog overrides its display:none.
          className="m-auto h-[92dvh] w-[min(72rem,92vw)] flex-col rounded-lg border border-border bg-background p-0 text-foreground shadow-lg backdrop:bg-foreground/40 open:flex"
        >
          <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
            <h2 className="text-sm font-semibold">Fetch run output</h2>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                placeholder="Filter output…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Filter the run output"
                className="w-64 pl-8"
              />
            </div>
            <span className="text-xs text-muted-foreground">
              {query.trim()
                ? `${shown.length} of ${lines.length} lines`
                : `${lines.length} line${lines.length === 1 ? '' : 's'}`}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setOpen(false)}
              aria-label="Close the run output"
              className="ml-auto"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div
            ref={logRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              following.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_BOTTOM_PX;
            }}
            className="min-h-0 flex-1 overflow-auto px-4 py-3"
          >
            {shown.length === 0 ? (
              <p className="text-xs text-muted-foreground">No line matches that.</p>
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
                {shown.join('\n')}
              </pre>
            )}
          </div>
        </dialog>
      )}
    </div>
  );
}

// A dialog, not a dropdown: no chevron, which was also the 16px a phone's header lacked.
function LogButton({ onOpen }: { onOpen: () => void }) {
  return (
    <Button size="sm" variant="ghost" onClick={onOpen} className="text-muted-foreground">
      Log
    </Button>
  );
}

/** Run while idle, Stop while a run is in flight: one width whichever it says. */
function RunButton({
  running,
  onStart,
  onStop,
}: {
  running: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  return (
    <Button
      size="sm"
      variant={running ? 'outline' : 'default'}
      onClick={running ? onStop : onStart}
      className="w-16 gap-1.5"
    >
      {running ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
      {running ? 'Stop' : 'Run'}
    </Button>
  );
}

/**
 * How long the run has gone, or how it ended, in a word; empty before the first run.
 * The last line carries the pid and the exit code, so it is the tooltip.
 */
function RunStatus({
  outcome,
  startedAt,
  lastLine,
  error,
}: {
  outcome: Outcome;
  startedAt: number | null;
  lastLine: string;
  error: string | null;
}) {
  const running = outcome === 'running';
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const ended = outcome && outcome !== 'running' ? ENDED_AS[outcome] : '';
  const status = running && startedAt ? elapsedOf(startedAt, now) : ended;
  // 56px holds the widest, "119m 59s" at 52px and "canceled" at 48px; min-w-0 lets a
  // phone's header cut it rather than overflow.
  return (
    <span
      title={error ?? lastLine}
      className={cn(
        'w-14 min-w-0 truncate text-xs tabular-nums',
        error || outcome === 'failed' ? 'text-destructive' : 'text-muted-foreground',
      )}
    >
      {error ?? status}
    </span>
  );
}
