// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

import { ChipInput } from '#src/components/ChipInput.js';

afterEach(cleanup);

const OPTIONS = ['English', 'Spanish', 'Russian', 'Romanian'];

function show(props: Partial<React.ComponentProps<typeof ChipInput>> = {}) {
  const onChange = vi.fn();
  render(
    <>
      <label htmlFor="chips">Languages</label>
      <ChipInput id="chips" value={[]} onChange={onChange} options={OPTIONS} {...props} />
    </>,
  );
  return { onChange, field: screen.getByLabelText('Languages') };
}

// Focus first: the suggestion list only opens for a field being typed into.
const type = (field: HTMLElement, value: string) => {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
};

describe('ChipInput', () => {
  it('adds what was typed when there is nothing to pick', () => {
    const { onChange, field } = show({ options: [] });
    type(field, 'react');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(['react']);
  });

  it('offers only the options matching what is typed', () => {
    const { field } = show();
    type(field, 'rom');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Romanian']);
    // Matching is on any part of the word, not just its start.
    type(field, 'an');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Spanish',
      'Russian',
      'Romanian',
    ]);
  });

  it('picks the active option with the keyboard', () => {
    const { onChange, field } = show();
    type(field, 'spa');
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(['Spanish']);
  });

  it('stores the spelling the option uses, not the one typed', () => {
    const { onChange, field } = show();
    type(field, 'english');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(['English']);
  });

  it('refuses a duplicate, whatever its case', () => {
    const { onChange, field } = show({ value: ['English'] });
    type(field, 'ENGLISH');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('never suggests something already chosen', () => {
    const { field } = show({ value: ['English'] });
    type(field, 'en');
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('removes a chip by its own button', () => {
    const { onChange } = show({ value: ['English', 'Spanish'] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove English' }));
    expect(onChange).toHaveBeenCalledWith(['Spanish']);
  });

  it('takes the last chip back on backspace, but only with nothing typed', () => {
    const { onChange, field } = show({ value: ['English'] });
    type(field, 'ru');
    fireEvent.keyDown(field, { key: 'Backspace' });
    expect(onChange).not.toHaveBeenCalled();

    type(field, '');
    fireEvent.keyDown(field, { key: 'Backspace' });
    expect(onChange).toHaveBeenCalledWith([]);
  });

  // The language list is what the detectors can name: a value outside it would
  // never match anything the classifier reports.
  it('refuses a value off the list when custom values are not allowed', () => {
    const { onChange, field } = show({ allowCustom: false });
    type(field, 'Klingon');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();

    type(field, 'Russian');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(['Russian']);
  });

  it('treats a comma as the end of an entry, so a pasted habit still works', () => {
    const { onChange, field } = show({ options: [] });
    type(field, 'vue');
    fireEvent.keyDown(field, { key: ',' });
    expect(onChange).toHaveBeenCalledWith(['vue']);
  });
});

describe('when the list has gone away', () => {
  it('comes back once the query is specific enough, with no click away and back', () => {
    const { field } = show();
    type(field, 'ru');
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);

    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('option')).toBeNull();

    // Two more characters are still the dismissed query.
    type(field, 'ru');
    expect(screen.queryByRole('option')).toBeNull();

    type(field, 'rus');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Russian']);
  });

  // The blur timer used to keep running: it fired after the field was focused
  // again and closed the list under the cursor.
  it('stays open when focus comes back before the blur settles', async () => {
    vi.useFakeTimers();
    try {
      const { field } = show();
      type(field, 'rus');
      expect(screen.getAllByRole('option').length).toBe(1);

      fireEvent.blur(field);
      fireEvent.focus(field);
      await act(async () => {
        vi.advanceTimersByTime(500);
      });

      expect(screen.getAllByRole('option').length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes when focus really is gone', async () => {
    vi.useFakeTimers();
    try {
      const { field } = show();
      type(field, 'rus');
      fireEvent.blur(field);
      await act(async () => {
        vi.advanceTimersByTime(500);
      });

      expect(screen.queryByRole('option')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // A pattern's quantifier holds commas, e.g. \d{2,4}.
  it('keeps a comma in an entry the field keeps verbatim', () => {
    const { onChange, field } = show({
      options: [],
      isVerbatim: (draft) => draft.startsWith('re:'),
    });
    type(field, 're:/\\d{2');
    fireEvent.keyDown(field, { key: ',' });
    expect(onChange).not.toHaveBeenCalled();
    type(field, 'x.com');
    fireEvent.keyDown(field, { key: ',' });
    expect(onChange).toHaveBeenCalledWith(['x.com']);
  });

  // \d and \D are opposite patterns, not one entry spelled twice.
  it('tells verbatim entries apart by case', () => {
    const { onChange, field } = show({
      options: [],
      value: ['re:/\\d+$'],
      isVerbatim: (draft) => draft.startsWith('re:'),
    });
    type(field, 're:/\\D+$');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(['re:/\\d+$', 're:/\\D+$']);
  });
});
