import { GHOST_SIGNAL_LABELS, readDropReason } from '@postingwatch/core/drop-labels';
import type { GhostAssessment, Job } from '../api';
import { Badge } from './ui/badge';

type GhostSignal = GhostAssessment['signals'][number];

const MODEL_SAYS: Record<'ghost' | 'real', string> = {
  ghost: 'AI says likely ghost',
  real: 'AI says a real opening',
};

/** The signal with what tripped it: "Posted again: Reposted 2 hours ago". */
export function describeSignal(signal: GhostSignal): string {
  const head = signal.says ? MODEL_SAYS[signal.says] : GHOST_SIGNAL_LABELS[signal.id];
  return signal.detail ? `${head}: ${signal.detail}` : head;
}

/** The likely-ghost chip. Its tooltip names each signal, one per line. */
export function GhostChip({ ghost, className }: { ghost: GhostAssessment; className?: string }) {
  return (
    <Badge
      variant="outline"
      className={className}
      title={ghost.signals.map(describeSignal).join('\n')}
    >
      ghost?
    </Badge>
  );
}

/** The badge breaks a long word anywhere, so it wraps inside its cell instead of running over the next column. */
export function StatusBadge({ job }: { job: Job }) {
  return (
    <Badge
      variant={statusVariant(job)}
      className="max-w-full [overflow-wrap:anywhere]"
      // The stored code, which the logs and the API use.
      title={job.reason ?? undefined}
    >
      {statusLabel(job)}
    </Badge>
  );
}

type BadgeVariant = React.ComponentProps<typeof Badge>['variant'];

const VARIANT_BY_CODE: Readonly<Record<string, BadgeVariant>> = {
  isRelevant: 'destructive',
  isRemote: 'warning',
  requiresGovEligibility: 'warning',
  belowMinSalary: 'warning',
  lang: 'yellow',
  requiresOtherLanguage: 'yellow',
};

function statusVariant(job: Job): BadgeVariant {
  if (job.status === 'passed') return 'success';
  if (job.status === 'geo') return 'yellow';
  if (job.status !== 'dropped' || !job.reason) return 'muted';
  return VARIANT_BY_CODE[readDropReason(job.reason).code] ?? 'muted';
}

// Matched everything, hires only where we can't be: name the places.
function geoLabel(job: Job): string {
  const where = (job.locations ?? []).join(', ');
  return where ? `Hires only in ${where.slice(0, 40)}` : 'Hires only elsewhere';
}

const STATUS_LABEL: Record<Job['status'], (job: Job) => string> = {
  pending: () => 'Pending',
  processing: () => 'Processing',
  passed: () => 'Sent',
  geo: geoLabel,
  dropped: (job) => (job.reason ? readDropReason(job.reason).label : 'Dropped'),
  failed: (job) => `Error: ${job.reason ?? 'unknown'}`,
};

const statusLabel = (job: Job): string => STATUS_LABEL[job.status](job);
