import { describe, expect, it } from 'vitest';
import { pickPostingInput, postingModelText } from '#src/posting-input.js';
import { GENERIC_HANDLER } from '#src/types.js';

describe('postingModelText', () => {
  it("puts the board's fields above the posting, which they often are not in", () => {
    const text = postingModelText('Build UI in React.', {
      title: 'Software Engineer - Apple Cloud UI',
      company: 'Apple',
      workTypes: ['remote', 'hybrid'],
    });
    expect(text).toBe(
      [
        'JOB BOARD LISTING',
        'Title: Software Engineer - Apple Cloud UI',
        'Company: Apple',
        'Work type: remote, hybrid',
        '',
        'Build UI in React.',
      ].join('\n'),
    );
  });

  // A board lists one place for a role the text opens wider; only the text may limit the scope.
  it("never shows the board's location", () => {
    const facts = { title: 'Dev', location: 'Poland, Armenia, United Kingdom' };
    expect(postingModelText('Remote worldwide.', facts)).not.toContain('Poland');
  });

  it('leaves out the fields the board did not give, and the header when it gave none', () => {
    expect(postingModelText('Body.', { workTypes: ['remote'] })).toBe(
      'JOB BOARD LISTING\nWork type: remote\n\nBody.',
    );
    expect(postingModelText('Body.', { title: ' ', workTypes: [] })).toBe('Body.');
  });

  it('puts the listing, then the apply form, ahead of the posting the length cap trims', () => {
    const text = postingModelText('Body.', { title: 'Dev' }, [
      { label: 'Are you based in the EU?', isRequired: true },
    ]);
    expect(text.startsWith('JOB BOARD LISTING\nTitle: Dev\n\nAPPLY FORM QUESTIONS')).toBe(true);
    expect(text.indexOf('Are you based in the EU?')).toBeLessThan(text.indexOf('Body.'));
  });
});

describe('pickPostingInput', () => {
  const PARAGRAPH = 'About the Role. '.repeat(20);
  const PAGE = 'Full Stack Engineer\nFull Time (On Site)\nDoha, Qatar\nBuild things.';
  const facts = (handler: string, description = PARAGRAPH) => ({
    url: 'https://careers.example.com/jobs/full-stack-3',
    site: 'careers.example.com',
    handler,
    title: 'Infinite Possibilities. One Team',
    company: 'admin@gmail.com',
    description,
    text: PAGE,
  });

  it("reads a board handler's parsed description", () => {
    expect(pickPostingInput(facts('lever')).text).toBe(PARAGRAPH);
  });

  it('reads the page text of a board page whose description is too short to be one', () => {
    expect(pickPostingInput(facts('lever', 'About the Role.')).text).toBe(PAGE);
  });

  it('reads the page text of a generic page, never its JSON-LD description', () => {
    expect(pickPostingInput(facts(GENERIC_HANDLER)).text).toBe(PAGE);
  });
});
