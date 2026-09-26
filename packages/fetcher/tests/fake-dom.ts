import { vi } from 'vitest';

/** Text length per selector, for one poll. A missing key is an element not in the DOM. */
export type DomState = Record<string, number>;

/**
 * An `evaluate` that runs the page expression it is handed against one scripted
 * state per call, holding the last, so a readiness gate is tested on its own JS.
 */
export function domTimeline(states: DomState[]) {
  let poll = 0;
  return vi.fn(async (expression: string): Promise<unknown> => {
    const state = states[Math.min(poll++, states.length - 1)];
    const element = (selector: string) =>
      selector in state ? { textContent: 'x'.repeat(state[selector]) } : null;
    const document = { querySelector: element, body: element('body') };
    return new Function('document', `return ${expression}`)(document);
  });
}
