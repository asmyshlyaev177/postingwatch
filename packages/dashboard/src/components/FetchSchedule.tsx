import { useEffect, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import {
  DEFAULT_FETCH_EVERY_MINUTES,
  MAX_FETCH_EVERY_MINUTES,
  MIN_FETCH_EVERY_MINUTES,
} from '@postingwatch/core/fetch-interval';
import type { FetchRunState, FetchSchedule as Schedule } from '../api';
import { useFetchSchedule } from '../hooks/useFetchSchedule';
import { cn } from '../lib/utils';
import { DurationField } from './DurationField';
import { Button } from './ui/button';

// The field takes digits under the floor while they are typed; what is saved is held to the range.
const toRange = (minutes: number): number =>
  Math.min(MAX_FETCH_EVERY_MINUTES, Math.max(MIN_FETCH_EVERY_MINUTES, minutes));

/** Long enough for a run of arrow presses or wheel notches to land as one save. */
const SAVE_DELAY_MS = 800;

function describeSchedule(schedule: Schedule | undefined): string {
  if (!schedule?.enabled || schedule.nextRunAt === null) return 'Paused';
  const at = new Date(schedule.nextRunAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Next run ${at}`;
}

/** How often the API starts runs of its own, and the switch that arms it, right of Run. */
export function FetchSchedule({ outcome }: { outcome: FetchRunState['outcome'] }) {
  const { schedule, save } = useFetchSchedule(outcome);
  // Null shows the stored interval; a refused save keeps what was set, to correct it.
  const [draft, setDraft] = useState<number | null>(null);
  const everyMinutes = draft ?? schedule?.everyMinutes ?? DEFAULT_FETCH_EVERY_MINUTES;
  const error = save.error?.message ?? null;

  const send = (enabled: boolean, value = toRange(everyMinutes)) =>
    save.mutate(
      { everyMinutes: value, enabled },
      // A change made while this save was out stays a draft, for the next one.
      { onSuccess: () => setDraft((held) => (held === value ? null : held)) },
    );

  const commit = () => {
    if (!schedule || draft === null || save.isPending) return;
    const value = toRange(draft);
    if (value === schedule.everyMinutes) {
      setDraft(null);
      save.reset();
      return;
    }
    setDraft(value);
    send(schedule.enabled, value);
  };

  useEffect(() => {
    if (draft === null) return;
    const timer = setTimeout(commit, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
    // `commit` reads only these; a pending save ending is a reason to try again.
  }, [draft, schedule, save.isPending]);

  return (
    <div className="flex min-w-0 items-center gap-1">
      <span className="hidden text-xs text-muted-foreground sm:inline">every</span>
      <DurationField
        label="Run every"
        minutes={everyMinutes}
        min={MIN_FETCH_EVERY_MINUTES}
        max={MAX_FETCH_EVERY_MINUTES}
        onChange={setDraft}
        onCommit={commit}
        invalid={Boolean(error)}
        title={error ?? 'How often the API starts a fetch run'}
      />
      <Button
        size="sm"
        variant="ghost"
        disabled={!schedule || save.isPending}
        // Keeps focus in the field: its blur would save first and disable this button mid-press.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => send(!schedule?.enabled)}
        aria-label={schedule?.enabled ? 'Pause schedule' : 'Start schedule'}
        title={error ?? describeSchedule(schedule)}
        className={cn('w-7 shrink-0 px-0', error ? 'text-destructive' : 'text-muted-foreground')}
      >
        {schedule?.enabled ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
      </Button>
    </div>
  );
}
