// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React, { useState } from 'react';
import { DurationField } from '#src/components/DurationField.js';

const onCommit = vi.fn();

function Harness({ start }: { start: number }) {
  const [minutes, setMinutes] = useState(start);
  return (
    <>
      <DurationField
        label="Run every"
        minutes={minutes}
        min={15}
        max={1440}
        onChange={setMinutes}
        onCommit={onCommit}
      />
      <button type="button">elsewhere</button>
    </>
  );
}

const hours = () => screen.getByRole('spinbutton', { name: 'Hours' });
const minutes = () => screen.getByRole('spinbutton', { name: 'Minutes' });
const shown = () => screen.getByRole('group', { name: 'Run every' }).textContent;

function renderAt(start: number) {
  render(<Harness start={start} />);
}

const type = (segment: HTMLElement, ...keys: string[]) => {
  for (const key of keys) fireEvent.keyDown(segment, { key });
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the duration field', () => {
  it('shows minutes as HH:MM, with each segment a spinbutton', () => {
    renderAt(90);
    expect(shown()).toBe('01:30');
    expect(hours().getAttribute('aria-valuenow')).toBe('1');
    expect(hours().getAttribute('aria-valuetext')).toBe('1 hour');
    expect(minutes().getAttribute('aria-valuenow')).toBe('30');
    expect(minutes().getAttribute('aria-valuetext')).toBe('30 minutes');
  });

  it('steps hours by one and minutes by five, carrying into the hours', () => {
    renderAt(60);
    type(hours(), 'ArrowUp');
    expect(shown()).toBe('02:00');
    type(hours(), 'ArrowDown');
    type(minutes(), 'ArrowDown');
    expect(shown()).toBe('00:55');
    type(minutes(), 'ArrowUp');
    expect(shown()).toBe('01:00');
  });

  it('holds the total to 00:15..24:00', () => {
    renderAt(60);
    type(hours(), 'ArrowDown');
    expect(shown()).toBe('00:15');
    type(minutes(), 'ArrowDown');
    expect(shown()).toBe('00:15');

    cleanup();
    renderAt(23 * 60 + 30);
    type(hours(), 'ArrowUp');
    expect(shown()).toBe('24:00');
  });

  // Like a native time input: "0" waits for a second digit, "1" completes 01 and moves on.
  it('fills a segment from two typed digits, then moves from hours to minutes', () => {
    renderAt(2 * 60 + 45);
    hours().focus();
    type(hours(), '0');
    expect(hours().textContent).toBe('00');
    expect(document.activeElement).toBe(hours());
    type(hours(), '1');
    expect(shown()).toBe('01:45');
    expect(document.activeElement).toBe(minutes());

    type(minutes(), '3');
    expect(shown()).toBe('01:03');
    type(minutes(), '0');
    expect(shown()).toBe('01:30');
  });

  // The floor would turn the "0" of "02" into 00:15, and those 15 minutes would stay.
  it('holds no floor while digits are typed', () => {
    renderAt(60);
    hours().focus();
    type(hours(), '0');
    expect(shown()).toBe('00:00');
    type(hours(), '2');
    expect(shown()).toBe('02:00');
  });

  it('takes an hour digit that cannot start two digits as the whole hour', () => {
    renderAt(60);
    hours().focus();
    type(hours(), '5');
    expect(shown()).toBe('05:00');
    expect(document.activeElement).toBe(minutes());
  });

  it('clears the typed segment on Backspace', () => {
    renderAt(90);
    type(minutes(), 'Backspace');
    expect(shown()).toBe('01:00');
  });

  it('steps on the wheel without scrolling the page', () => {
    renderAt(60);
    expect(fireEvent.wheel(hours(), { deltaY: -100 })).toBe(false);
    expect(shown()).toBe('02:00');
    fireEvent.wheel(minutes(), { deltaY: 100 });
    expect(shown()).toBe('01:55');
  });

  it('moves between the segments with the arrows', () => {
    renderAt(60);
    hours().focus();
    type(hours(), 'ArrowRight');
    expect(document.activeElement).toBe(minutes());
    type(minutes(), 'ArrowLeft');
    expect(document.activeElement).toBe(hours());
  });

  it('commits on Enter, and when focus leaves the field but not when it moves inside it', () => {
    renderAt(60);
    type(hours(), 'Enter');
    expect(onCommit).toHaveBeenCalledTimes(1);

    fireEvent.blur(hours(), { relatedTarget: minutes() });
    expect(onCommit).toHaveBeenCalledTimes(1);
    fireEvent.blur(minutes(), { relatedTarget: screen.getByRole('button', { name: 'elsewhere' }) });
    expect(onCommit).toHaveBeenCalledTimes(2);
  });
});
