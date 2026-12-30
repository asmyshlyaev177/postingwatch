import { describe, expect, it } from 'vitest';
import { readDropReason } from '#src/drop-labels.js';
import * as fmt from '#src/log-formats.js';
import { PRESCREEN_FIELDS } from '#src/prescreen-prompt.js';

const labelOf = (reason: string) => readDropReason(reason).label;

describe('readDropReason', () => {
  it.each([
    ['isRemote=false', 'Not remote'],
    ['isRelevant=false', 'Not relevant'],
    ['belowMinSalary=true', 'Below minimum salary'],
    ['stop-word=.Net', 'Stop word: .Net'],
    ['blacklisted-company=A=B, Inc', 'Blocked company: A=B, Inc'],
    ['keywords=1/2', '1 of 2 keywords'],
    ['age>3d', 'Older than 3 days'],
    ['lang=description=DE', 'Written in German'],
    ['lang=required', 'Needs another language'],
    ['simhash-dup dist=4', 'Duplicate'],
    ['filter=>200 applicants', '>200 applicants'],
    ['filter=closed', 'Closed'],
    ['filter=region=US only', 'US only'],
  ])('shows %s as "%s"', (reason, label) => {
    expect(labelOf(reason)).toBe(label);
  });

  it('shows a gate alike whichever model closed it', () => {
    expect(readDropReason('prescreen:isRemote')).toEqual(readDropReason('isRemote=false'));
    expect(labelOf('prescreen:requiresOtherLanguage')).toBe(labelOf('lang=required'));
  });

  it('keeps a reason it does not know, an error message above all', () => {
    expect(labelOf('no answer from the model')).toBe('no answer from the model');
    expect(labelOf('some-new-gate=7')).toBe('some-new-gate=7');
  });

  // A drop added to log-formats.ts with no label here would reach the list as its code.
  const ARGS = {
    url: 'https://example.com/jobs/1',
    found: ['react'],
    min: 2,
    maxDays: 3,
    distance: 4,
    filter: 'closed',
    stopWord: 'Manager',
    company: 'Cobalt Heron',
    langSource: 'description',
    lang: 'de',
    signals: ['closed', 'template'],
  };
  const isDrop = (entry: unknown): entry is { reason: (args: object) => string } =>
    typeof (entry as { reason?: unknown }).reason === 'function';
  const reasons = Object.entries(fmt).flatMap(([name, entry]) => {
    if (!isDrop(entry)) return [];
    if (name !== 'scraperDropPrescreen') return [[name, entry.reason(ARGS)]];
    return PRESCREEN_FIELDS.map((field) => [`${name} ${field}`, entry.reason({ ...ARGS, field })]);
  });

  it.each(reasons)('has words for %s (%s)', (_, reason) => {
    expect(labelOf(reason)).not.toBe(reason);
    expect(labelOf(reason)).toMatch(/^[A-Z0-9>]/);
  });
});
