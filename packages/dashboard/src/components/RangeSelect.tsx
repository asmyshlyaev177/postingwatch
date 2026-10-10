import { isRange } from '../hooks/useDashboardState';
import type { Range } from '../hooks/useDashboardState';
import { cn } from '../lib/utils';

export const SELECT_CLASS =
  'h-8 rounded-md border border-input bg-background px-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

interface RangeSelectProps {
  value: Range;
  onChange: (range: Range) => void;
  /** The API's own window, for the first option's label; null until health loads. */
  maxAgeDays: number | null;
  label: string;
  disabled?: boolean;
  className?: string;
}

/** How far back a view goes; the list and the site-health dialog offer the same choices. */
export function RangeSelect({
  value,
  onChange,
  maxAgeDays,
  label,
  disabled,
  className,
}: RangeSelectProps) {
  return (
    <select
      value={value}
      onChange={(e) => {
        if (isRange(e.target.value)) onChange(e.target.value);
      }}
      aria-label={label}
      title={label}
      disabled={disabled}
      className={cn(SELECT_CLASS, 'disabled:opacity-50', className)}
    >
      <option value="recent">{maxAgeDays ? `Last ${maxAgeDays} days` : 'Recent'}</option>
      {maxAgeDays !== 7 && <option value="week">Last 7 days</option>}
      <option value="month">Last 30 days</option>
      <option value="all">All time</option>
    </select>
  );
}
