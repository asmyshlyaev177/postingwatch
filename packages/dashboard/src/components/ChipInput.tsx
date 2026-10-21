import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { cn } from '../lib/utils';

/** A long suggestion list is a scroll, not a wall: the input narrows it. */
const MAX_SUGGESTIONS = 50;

/** A query this specific brings a dismissed list back, so correcting an entry
 *  never needs a click away and back. */
const REOPEN_AFTER_CHARS = 3;

/** Long enough for a click on a suggestion to land before the list goes. */
const BLUR_GRACE_MS = 120;

export interface ChipInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  /** Offered while typing. Matching is case-insensitive on any part of the word. */
  options?: string[];
  /** Whether a value that matches no option can be added. */
  allowCustom?: boolean;
  placeholder?: string;
  /** Whether an entry is kept as typed: a comma is part of it and case tells it from another. */
  isVerbatim?: (entry: string) => boolean;
  id?: string;
  'aria-labelledby'?: string;
}

const sameValue = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function ChipInput({
  value,
  onChange,
  options = [],
  allowCustom = true,
  placeholder,
  isVerbatim,
  id,
  'aria-labelledby': labelledBy,
}: ChipInputProps) {
  const [draft, setDraft] = useState('');
  const [active, setActive] = useState(-1);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listId = useId();

  useEffect(() => () => clearTimeout(blurTimer.current ?? undefined), []);

  const matches = useMemo(() => {
    const needle = draft.trim().toLowerCase();
    const chosen = new Set(value.map((v) => v.toLowerCase()));
    return options
      .filter((o) => !chosen.has(o.toLowerCase()) && (!needle || o.toLowerCase().includes(needle)))
      .slice(0, MAX_SUGGESTIONS);
  }, [draft, options, value]);

  const open = focused && !dismissed && matches.length > 0;

  function add(entry: string) {
    const trimmed = entry.trim();
    if (!trimmed) return;
    if (!allowCustom && !options.some((o) => sameValue(o, trimmed))) return;
    // The stored spelling is the option's, so a typed "english" is saved as the
    // name the detector actually reports.
    const canonical = options.find((o) => sameValue(o, trimmed)) ?? trimmed;
    const isSame = isVerbatim?.(canonical)
      ? (v: string) => v === canonical
      : (v: string) => sameValue(v, canonical);
    if (!value.some(isSame)) onChange([...value, canonical]);
    setDraft('');
    setActive(-1);
  }

  const removeAt = (index: number) => onChange(value.filter((_, i) => i !== index));

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => (matches.length === 0 ? -1 : (i + step + matches.length) % matches.length));
      return;
    }
    const endsEntry = event.key === ',' && !isVerbatim?.(draft);
    if (event.key === 'Enter' || endsEntry) {
      event.preventDefault();
      add(active >= 0 && matches[active] ? matches[active] : draft);
      return;
    }
    if (event.key === 'Escape') {
      setActive(-1);
      setDismissed(true);
      return;
    }
    // Only on an empty draft, so it never eats a character being corrected.
    if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      removeAt(value.length - 1);
    }
  }

  return (
    <div className="relative">
      <div
        className="flex min-h-8 flex-wrap items-center gap-1 rounded-md border border-input bg-background px-2 py-1 shadow-sm focus-within:ring-1 focus-within:ring-ring"
        onClick={() => inputRef.current?.focus()}
      >
        {value.map((entry, index) => (
          <span
            key={entry}
            className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-foreground"
          >
            {entry}
            <button
              type="button"
              aria-label={`Remove ${entry}`}
              className="text-muted-foreground hover:text-destructive"
              onClick={() => removeAt(index)}
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-labelledby={labelledBy}
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          className="min-w-[6rem] flex-1 bg-transparent py-0.5 text-sm outline-none placeholder:text-muted-foreground"
          placeholder={value.length === 0 ? placeholder : ''}
          value={draft}
          onChange={(e) => {
            const next = e.target.value;
            setDraft(next);
            setActive(-1);
            if (next.trim().length >= REOPEN_AFTER_CHARS) setDismissed(false);
          }}
          onKeyDown={onKeyDown}
          // Cancels the pending blur: without it a refocus is undone 120ms later
          // by the timer the blur left running, and only a second click helps.
          onFocus={() => {
            clearTimeout(blurTimer.current ?? undefined);
            setFocused(true);
          }}
          onBlur={() => {
            blurTimer.current = setTimeout(() => setFocused(false), BLUR_GRACE_MS);
          }}
        />
      </div>

      <ul
        id={listId}
        role="listbox"
        hidden={!open}
        className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-border bg-background py-1 shadow-lg"
      >
        {matches.map((match, index) => (
          <li
            key={match}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === active}
            className={cn(
              'cursor-pointer px-3 py-1 text-xs',
              index === active ? 'bg-accent text-accent-foreground' : 'hover:bg-muted',
            )}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              add(match);
              inputRef.current?.focus();
            }}
          >
            {match}
          </li>
        ))}
      </ul>
    </div>
  );
}
