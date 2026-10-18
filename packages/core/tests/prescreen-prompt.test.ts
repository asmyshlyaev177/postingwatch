import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PRESCREEN_PROMPT,
  DEFAULT_PRESCREEN_QUESTIONS,
  PRESCREEN_FIELDS,
  parsePrescreenPrompt,
  renderPrescreenPrompt,
  validatePrescreenPrompt,
} from '#src/prescreen-prompt.js';

/** Five minimal sections; `edit` rewrites one field's block. */
function buildText(edit: Partial<Record<string, string>> = {}): string {
  return PRESCREEN_FIELDS.map(
    (field) => edit[field] ?? `# ${field}\nAsk about ${field}.\nYES: yes ${field}\nNO: no ${field}`,
  ).join('\n\n');
}

describe('renderPrescreenPrompt and parsePrescreenPrompt', () => {
  it('round-trips the shipped questions exactly', () => {
    expect(parsePrescreenPrompt(renderPrescreenPrompt(DEFAULT_PRESCREEN_QUESTIONS))).toEqual(
      DEFAULT_PRESCREEN_QUESTIONS,
    );
    expect(DEFAULT_PRESCREEN_PROMPT).toBe(renderPrescreenPrompt(DEFAULT_PRESCREEN_QUESTIONS));
  });

  it('writes one "# field" section per question in gate order', () => {
    const headers = DEFAULT_PRESCREEN_PROMPT.split('\n').filter((line) => line.startsWith('# '));
    expect(headers).toEqual(PRESCREEN_FIELDS.map((field) => `# ${field}`));
  });

  it('accepts extra blank lines between sections and Windows line endings', () => {
    const text = `\n\n${buildText().replace(/\n\n/g, '\n\n\n\n')}\n\n`.replace(/\n/g, '\r\n');
    const questions = parsePrescreenPrompt(text);
    expect(questions.isJob).toEqual({
      instructions: 'Ask about isJob.',
      criteria: { true: 'yes isJob', false: 'no isJob' },
    });
    expect(questions.belowMinSalary.criteria.false).toBe('no belowMinSalary');
  });

  it('keeps placeholders as text', () => {
    const text = buildText({
      requiresOtherLanguage:
        '# requiresOtherLanguage\nA language other than {{langs}}?\nYES: not {{langs}}\nNO: only {{langs}}',
    });
    expect(parsePrescreenPrompt(text).requiresOtherLanguage).toEqual({
      instructions: 'A language other than {{langs}}?',
      criteria: { true: 'not {{langs}}', false: 'only {{langs}}' },
    });
  });

  it('takes the first YES: and NO: lines as the criteria, wherever they sit', () => {
    const text = buildText({
      isRemote: '# isRemote\nYES: first yes\nRule one.\nNO: first no\nYES: second yes\nRule two.',
    });
    expect(parsePrescreenPrompt(text).isRemote).toEqual({
      instructions: 'Rule one.\nYES: second yes\nRule two.',
      criteria: { true: 'first yes', false: 'first no' },
    });
  });

  it.each([
    ['an unknown header', buildText().replace('# isJob', '# isJobb'), /isJobb/],
    ['a duplicate field', `${buildText()}\n\n# isRemote\nAgain.\nYES: a\nNO: b`, /isRemote.*twice/],
    ['a missing field', buildText({ belowMinSalary: '' }), /belowMinSalary.*missing/],
    [
      'a missing YES line',
      buildText({ requiresGovEligibility: '# requiresGovEligibility\nAsk.\nNO: no' }),
      /requiresGovEligibility.*YES:/,
    ],
    [
      'a missing NO line',
      buildText({ requiresOtherLanguage: '# requiresOtherLanguage\nAsk.\nYES: yes' }),
      /requiresOtherLanguage.*NO:/,
    ],
    ['an empty YES line', buildText({ isJob: '# isJob\nAsk.\nYES: \nNO: no' }), /isJob.*YES:/],
    ['no instructions', buildText({ isJob: '# isJob\nYES: yes\nNO: no' }), /isJob.*instructions/],
    ['text before the first section', `Preamble\n\n${buildText()}`, /line 1/],
  ])('refuses %s, naming the problem', (_label, text, message) => {
    expect(() => parsePrescreenPrompt(text)).toThrow(message);
  });
});

describe('validatePrescreenPrompt', () => {
  it('passes the shipped text and a blank one', () => {
    expect(validatePrescreenPrompt(DEFAULT_PRESCREEN_PROMPT)).toBeNull();
    expect(validatePrescreenPrompt('  \n')).toBeNull();
  });

  it('returns the parser message for a broken text', () => {
    expect(validatePrescreenPrompt(DEFAULT_PRESCREEN_PROMPT.replace('NO: ', 'No '))).toMatch(
      /isJob.*NO:/,
    );
  });
});
