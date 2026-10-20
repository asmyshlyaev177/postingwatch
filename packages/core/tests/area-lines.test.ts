import { describe, it, expect } from 'vitest';
import {
  DEFAULT_AREAS,
  DEFAULT_RELEVANT_AREAS,
  getAreaLineProblems,
  normalizeAreaLabel,
  parseAreaLines,
} from '#src/area-lines.js';

describe('parseAreaLines', () => {
  it('reads a label and its definition off each line, skipping blanks and // notes', () => {
    const areas = parseAreaLines(
      '// what the model sorts a posting into\n\nFrontend: browser UI\n sales : closes deals, carries a quota \n',
    );
    expect(areas).toEqual([
      { label: 'frontend', definition: 'browser UI' },
      { label: 'sales', definition: 'closes deals, carries a quota' },
    ]);
  });

  it('splits on the first colon only, so a definition may hold one', () => {
    expect(parseAreaLines('devops: SRE: on-call, CI/CD')).toEqual([
      { label: 'devops', definition: 'SRE: on-call, CI/CD' },
    ]);
  });

  it('leaves a line it cannot read out, which getAreaLineProblems names', () => {
    expect(parseAreaLines('no colon here\nqa: testing')).toEqual([
      { label: 'qa', definition: 'testing' },
    ]);
  });
});

describe('normalizeAreaLabel', () => {
  it('lowercases, trims and collapses spaces, so the model may echo a label loosely', () => {
    expect(normalizeAreaLabel('  Customer   Success ')).toBe('customer success');
    expect(normalizeAreaLabel(undefined)).toBe('');
  });
});

describe('getAreaLineProblems', () => {
  it('is empty for well-formed lines, notes and blanks included', () => {
    expect(getAreaLineProblems('// note\n\nfrontend: browser UI\nc#: .NET work')).toEqual([]);
  });

  it('names the line that has no `label: definition`', () => {
    expect(getAreaLineProblems('frontend: browser UI\nbackend')).toEqual([
      { number: 2, message: 'line 2 needs `label: what belongs to it`: backend' },
    ]);
  });

  it('names a blank label or a blank definition', () => {
    expect(getAreaLineProblems(': browser UI').map((p) => p.number)).toEqual([1]);
    expect(getAreaLineProblems('frontend:').map((p) => p.number)).toEqual([1]);
  });

  it('refuses a label the prompt or the env list could not carry', () => {
    for (const bad of ['a|b: x', 'a,b: x', 'a"b: x', 'a{b}: x']) {
      expect(getAreaLineProblems(bad), bad).toHaveLength(1);
    }
  });

  it('reserves `other` for what fits no area, and refuses a label twice', () => {
    expect(getAreaLineProblems('Other: the rest')).toHaveLength(1);
    expect(getAreaLineProblems('qa: testing\nQA: more testing').map((p) => p.number)).toEqual([2]);
  });
});

describe('the shipped taxonomy', () => {
  it('parses clean, and every relevant area is one of its labels', () => {
    expect(getAreaLineProblems(DEFAULT_AREAS)).toEqual([]);
    const labels = parseAreaLines(DEFAULT_AREAS).map((a) => a.label);
    for (const area of DEFAULT_RELEVANT_AREAS) expect(labels).toContain(area);
  });

  it('tries every relevant area before backend, so a mixed role gets the wanted label', () => {
    const labels = parseAreaLines(DEFAULT_AREAS).map((a) => a.label);
    for (const area of DEFAULT_RELEVANT_AREAS) {
      expect(labels.indexOf(area)).toBeLessThan(labels.indexOf('backend'));
    }
  });

  it('keeps a UI-led role with a non-Node server in fullstack', () => {
    const fullstack = parseAreaLines(DEFAULT_AREAS).find((a) => a.label === 'fullstack');
    expect(fullstack?.definition).toContain(
      'a server in another language when the UI is at least half',
    );
  });
});
