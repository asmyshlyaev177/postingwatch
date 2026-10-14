import { useId } from 'react';
import type { SearchMatch } from '@postingwatch/core/search-match';
import { ChipInput, type ChipInputProps } from './ChipInput';

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-[11px] leading-snug text-muted-foreground">{hint}</span>}
    </label>
  );
}

export function ChipField({
  label,
  hint,
  ...chip
}: { label: string; hint?: string } & ChipInputProps) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-foreground">
        {label}
      </label>
      <ChipInput id={id} {...chip} />
      {hint && <span className="block text-[11px] leading-snug text-muted-foreground">{hint}</span>}
    </div>
  );
}

/** A logical group of settings: a rule and the widest gap apart from the next, its blocks a gap apart. */
export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-6 border-t border-border pt-6 first:border-t-0 first:pt-0">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Fields that read as one setting (a list and how it is applied), kept close together. */
export function FieldGroup({ children }: { children: React.ReactNode }) {
  return <div className="space-y-1.5">{children}</div>;
}

export function Check({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-foreground">
      <input
        type="checkbox"
        className="h-3.5 w-3.5 accent-primary"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

const SEARCH_MATCH_LABELS: Record<SearchMatch, string> = {
  any: 'any one title (OR)',
  all: 'all titles together (AND)',
};

/** How the search keywords combine, beside the field that holds them. */
export function SearchMatchSelect({
  value,
  onChange,
}: {
  value: SearchMatch;
  onChange: (next: SearchMatch) => void;
}) {
  return (
    <Field
      label="Search match"
      hint="Any: a search per title, and a title holding one passes. All: one search for the titles together, and a title must hold them all."
    >
      <select
        className="block h-8 w-full rounded-md border border-input bg-background px-2 text-sm sm:max-w-xs"
        value={value}
        onChange={(e) => onChange(e.target.value as SearchMatch)}
      >
        {Object.entries(SEARCH_MATCH_LABELS).map(([match, label]) => (
          <option key={match} value={match}>
            {label}
          </option>
        ))}
      </select>
    </Field>
  );
}
