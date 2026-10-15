import { describe, it, expect } from 'vitest';
import {
  APPLY_FORM_LIMITS,
  clampApplyForm,
  withApplyQuestions,
  type ApplyQuestion,
} from '#src/apply-questions.js';

const POSTING = 'Senior Frontend Engineer\nRemote. React, TypeScript.';

describe('withApplyQuestions', () => {
  it('leaves the posting untouched when the form gave nothing', () => {
    expect(withApplyQuestions(POSTING, undefined)).toBe(POSTING);
    expect(withApplyQuestions(POSTING, [])).toBe(POSTING);
  });

  // LLM_MAX_PAGE_CHARS cuts the input's tail, so the form must come first to survive a long posting.
  it('puts the questions before the posting, marking required ones', () => {
    const input = withApplyQuestions(POSTING, [
      { label: 'Are you legally authorized to work in the U.S.?', isRequired: true },
      { label: 'Anything else?', isRequired: false },
    ]);
    expect(input).toBe(
      [
        'APPLY FORM QUESTIONS (the employer’s application form; * = required):',
        '- * Are you legally authorized to work in the U.S.?',
        '- Anything else?',
        '',
        'POSTING:',
        POSTING,
      ].join('\n'),
    );
  });

  it('shows a short pick-list whole, so a listed set of countries reaches the model', () => {
    const input = withApplyQuestions(POSTING, [
      {
        label: 'Where are you located?',
        isRequired: true,
        options: ['Sofia', 'Bulgaria', 'Other'],
      },
    ]);
    expect(input).toContain('- * Where are you located? [Sofia | Bulgaria | Other]');
  });

  it('shows a long picker by its ends and size, keeping a trailing "Other"', () => {
    const countries = Array.from({ length: 199 }, (_, i) => `Country${i}`).concat('Other');
    const input = withApplyQuestions(POSTING, [
      { label: 'Country of residence', isRequired: true, options: countries },
    ]);
    expect(input).toContain(
      '- * Country of residence [Country0 | Country1 | Country2 | … | Country197 | Country198 | Other] (200 options)',
    );
  });

  it('cuts a very long label and caps the block, saying how many questions it left out', () => {
    const questions: ApplyQuestion[] = Array.from({ length: 60 }, (_, i) => ({
      label: `Question ${i} ${'x'.repeat(1000)}`,
      isRequired: false,
    }));
    const input = withApplyQuestions(POSTING, questions);
    const block = input.slice(0, input.indexOf('\n\nPOSTING:'));
    expect(block.length).toBeLessThanOrEqual(2500);
    expect(block).toMatch(/\n- … \d+ more questions$/);
    expect(input.endsWith(POSTING)).toBe(true);
  });

  // A form's skill pickers can fill the budget before its location questions come up.
  it('skips a question that does not fit and keeps the shorter ones after it', () => {
    const skills = Array.from({ length: 4 }, (_, i) => `${'Long skill answer '.repeat(9)}${i}`);
    const input = withApplyQuestions(POSTING, [
      ...Array.from({ length: 6 }, (_, i) => ({
        label: `Which of these have you built? ${i}`,
        isRequired: true,
        options: skills,
      })),
      {
        label: 'Which country will you be working from?',
        isRequired: true,
        options: ['Canada', 'Other'],
      },
    ]);
    const block = input.slice(0, input.indexOf('\n\nPOSTING:'));
    expect(block.length).toBeLessThanOrEqual(2500);
    expect(block).toContain('- * Which country will you be working from? [Canada | Other]');
    expect(block).toMatch(/\n- … \d+ more questions$/);
  });
});

describe('clampApplyForm', () => {
  // The API refuses a form past these limits, and a refusal would lose the posting itself.
  it('cuts a form to what the API stores, never dropping a question it can keep', () => {
    const consent = 'I authorize an investigative consumer report. '.repeat(100);
    const picker = Array.from({ length: 900 }, (_, i) => `Option ${i} ${'x'.repeat(400)}`);
    const form = clampApplyForm([
      { label: consent, isRequired: true, options: picker },
      ...Array.from({ length: 300 }, (_, i) => ({ label: `Q${i}`, isRequired: false })),
    ]);
    expect(form).toHaveLength(APPLY_FORM_LIMITS.questions);
    expect(form[0].label.length).toBeLessThanOrEqual(APPLY_FORM_LIMITS.labelChars);
    expect(form[0].options).toHaveLength(APPLY_FORM_LIMITS.options);
    expect(Math.max(...form[0].options!.map((o) => o.length))).toBeLessThanOrEqual(
      APPLY_FORM_LIMITS.optionChars,
    );
    expect(form[1]).toEqual({ label: 'Q0', isRequired: false });
  });
});
