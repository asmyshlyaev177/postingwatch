import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { cn } from '../lib/utils';

// Hand-rolled: `<input type="time">` is a time of day, so AM/PM in some locales, 23:59 at most
// and no wheel.

type Segment = 'hours' | 'minutes';

/** What an arrow or a wheel notch moves each segment by, in minutes. */
const STEP: Record<Segment, number> = { hours: 60, minutes: 5 };
/** A first digit past these cannot start a two-digit value, so it is the whole value. */
const LAST_LEADING_DIGIT: Record<Segment, number> = { hours: 2, minutes: 5 };
const KEY_STEPS: Partial<Record<string, 1 | -1>> = { ArrowUp: 1, ArrowDown: -1 };

const pad = (n: number): string => String(n).padStart(2, '0');
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

type Refs = Record<Segment, RefObject<HTMLSpanElement | null>>;

/** React's onWheel is passive, so it cannot keep the page from scrolling under the field. */
function useWheelSteps(refs: Refs, step: (segment: Segment, direction: 1 | -1) => void): void {
  const latestStep = useRef(step);
  useEffect(() => {
    latestStep.current = step;
  });
  useEffect(() => {
    const unlisten = (['hours', 'minutes'] as const).map((segment) => {
      const el = refs[segment].current;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        latestStep.current(segment, e.deltaY < 0 ? 1 : -1);
      };
      el?.addEventListener('wheel', onWheel, { passive: false });
      return () => el?.removeEventListener('wheel', onWheel);
    });
    return () => unlisten.forEach((off) => off());
    // The segments live as long as the field; the step is read through the ref.
  }, []);
}

interface DurationFieldProps {
  label: string;
  minutes: number;
  min: number;
  max: number;
  onChange: (minutes: number) => void;
  /** Enter, or focus leaving the field. */
  onCommit: () => void;
  invalid?: boolean;
  title?: string;
}

/** A duration as HH:MM, each half a spinbutton that takes digits, arrows and the wheel. */
export function DurationField(props: DurationFieldProps) {
  const { label, minutes, min, max, onChange, onCommit, invalid, title } = props;
  const refs: Refs = {
    hours: useRef<HTMLSpanElement>(null),
    minutes: useRef<HTMLSpanElement>(null),
  };
  // The digits typed into the focused segment so far, as a native time input keeps them.
  const [typed, setTyped] = useState('');
  const hh = Math.floor(minutes / 60);
  const mm = minutes % 60;

  const set = (next: number) => onChange(Math.min(max, Math.max(min, next)));
  // No floor while digits go in: the "0" of "02" would become 00:15, and the 15 would stay.
  // The owner holds the floor when it saves.
  const setSegment = (segment: Segment, value: number) =>
    onChange(Math.min(max, segment === 'hours' ? value * 60 + mm : hh * 60 + value));
  const step = (segment: Segment, direction: 1 | -1) => {
    setTyped('');
    set(minutes + direction * STEP[segment]);
  };

  const typeDigit = (segment: Segment, digit: string) => {
    const buffer = typed + digit;
    setSegment(segment, Number(buffer));
    const isWhole = buffer.length === 2 || Number(digit) > LAST_LEADING_DIGIT[segment];
    setTyped(isWhole ? '' : buffer);
    if (isWhole && segment === 'hours') refs.minutes.current?.focus();
  };

  const onKeyDown = (segment: Segment) => (e: KeyboardEvent<HTMLSpanElement>) => {
    const direction = KEY_STEPS[e.key];
    const actions: Partial<Record<string, () => void>> = {
      ArrowLeft: () => refs.hours.current?.focus(),
      ArrowRight: () => refs.minutes.current?.focus(),
      Backspace: () => {
        setTyped('');
        setSegment(segment, 0);
      },
      Enter: onCommit,
    };
    const action = /^\d$/.test(e.key) ? () => typeDigit(segment, e.key) : actions[e.key];
    if (direction) step(segment, direction);
    else if (action) action();
    else return;
    e.preventDefault();
  };

  useWheelSteps(refs, step);

  const spin = (segment: Segment, value: number, valueMax: number, unit: string) => (
    <span
      ref={refs[segment]}
      role="spinbutton"
      tabIndex={0}
      aria-label={segment === 'hours' ? 'Hours' : 'Minutes'}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={valueMax}
      aria-valuetext={plural(value, unit)}
      onKeyDown={onKeyDown(segment)}
      onFocus={() => setTyped('')}
      className="rounded-sm px-px outline-none focus:bg-accent focus:text-accent-foreground"
    >
      {pad(value)}
    </span>
  );

  return (
    <div
      role="group"
      aria-label={label}
      aria-invalid={invalid || undefined}
      title={title}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onCommit();
      }}
      className={cn(
        'flex h-7 shrink-0 items-center rounded-md border border-input bg-background px-1.5 font-mono text-xs tabular-nums focus-within:ring-1 focus-within:ring-ring',
        invalid && 'border-destructive',
      )}
    >
      {spin('hours', hh, Math.floor(max / 60), 'hour')}
      <span aria-hidden="true">:</span>
      {spin('minutes', mm, 59, 'minute')}
    </div>
  );
}
