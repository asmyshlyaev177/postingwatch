// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { BrowserRouter } from 'react-router';

import { DAYS_OF_RANGE, freshWindowOf, useDashboardState } from '#src/hooks/useDashboardState.js';

/** Writes the state; stands in for ListControls. */
function Controls() {
  const { updateUrl } = useDashboardState();
  return React.createElement('button', {
    type: 'button',
    onClick: () => updateUrl({ filter: 'sent', search: 'react' }),
    children: 'change',
  });
}

/** Reads it; stands in for App, which turns it into the query. */
function Readout() {
  const { state } = useDashboardState();
  return React.createElement('output', null, `${state.filter}|${state.search}|${state.fresh}`);
}

beforeEach(() => window.history.replaceState(null, '', '/'));
afterEach(() => cleanup());

describe('the dashboard state', () => {
  // ListControls calls the hook rather than taking props, which only holds
  // because state-in-url keys its store on the default-state object.
  it('reaches a second component that calls the hook, without being passed down', () => {
    render(
      React.createElement(
        BrowserRouter,
        null,
        React.createElement(
          'div',
          null,
          React.createElement(Controls),
          React.createElement(Readout),
        ),
      ),
    );
    expect(screen.getByRole('status').textContent).toBe('sent||15');

    act(() => screen.getByRole('button').click());

    expect(screen.getByRole('status').textContent).toBe('sent|react|15');
  });

  it('falls back to the default window when the URL names one that does not exist', () => {
    expect(
      freshWindowOf({ filter: 'all', search: '', range: 'recent', fresh: 9999 as never }),
    ).toBe(15);
  });

  it('leaves `recent` to the API and asks for everything on `all`', () => {
    expect(DAYS_OF_RANGE.recent).toBeUndefined();
    expect(DAYS_OF_RANGE.all).toBe(0);
    expect(DAYS_OF_RANGE.week).toBe(7);
    expect(DAYS_OF_RANGE.month).toBe(30);
  });
});
