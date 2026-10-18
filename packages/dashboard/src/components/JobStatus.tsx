import { Fragment } from 'react';
import type { GhostAssessment, Job } from '../api';
import { Badge } from './ui/badge';

type GhostSignal = GhostAssessment['signals'][number];

const MODEL_SAYS: Record<'ghost' | 'real', string> = {
  ghost: 'model: likely ghost',
  real: 'model: a real opening',
};

/** The signal with what tripped it: "reposted: Reposted 2 hours ago". */
export function describeSignal(signal: GhostSignal): string {
  const head = signal.says ? MODEL_SAYS[signal.says] : signal.id;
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

/** A reason code has no space to break at (`requiresGovEligibility=true`): the chip breaks before each `=` first and
 *  anywhere after that, inside its cell instead of over the next column. */
export function StatusBadge({ job }: { job: Job }) {
  const [head, ...rest] = statusLabel(job).split('=');
  return (
    <Badge variant={statusVariant(job)} className="max-w-full [overflow-wrap:anywhere]">
      {head}
      {rest.map((part, i) => (
        <Fragment key={i}>
          <wbr />={part}
        </Fragment>
      ))}
    </Badge>
  );
}

const WARNING_REASONS = new Set([
  'isRemote=false',
  'requiresGovEligibility=true',
  'belowMinSalary=true',
  'prescreen:isRemote',
  'prescreen:requiresGovEligibility',
  'prescreen:belowMinSalary',
]);

function statusVariant(job: Job): React.ComponentProps<typeof Badge>['variant'] {
  if (job.status === 'passed') return 'success';
  if (job.status === 'geo') return 'yellow';
  if (job.status === 'pending' || job.status === 'processing') return 'muted';
  const reason = job.reason ?? '';
  if (reason === 'isRelevant=false') return 'destructive';
  if (WARNING_REASONS.has(reason)) return 'warning';
  if (reason.startsWith('lang=')) return 'yellow';
  return 'muted';
}

function statusLabel(job: Job): string {
  if (job.status === 'passed') return 'sent';
  if (job.status === 'failed') return `error: ${job.reason ?? 'unknown'}`;
  // Matched everything, hires only where we can't be: name the places.
  if (job.status === 'geo') {
    const where = (job.locations ?? []).join(', ');
    return where ? `geo: ${where.slice(0, 40)}` : 'geo-restricted';
  }
  if (job.status === 'dropped') return job.reason ?? 'dropped';
  return job.status;
}
