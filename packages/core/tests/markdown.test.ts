import { describe, it, expect } from 'vitest';
import { markdownToText } from '#src/markdown.js';
import { computeSimhash } from '#src/simhash.js';

describe('markdownToText', () => {
  it('keeps the words, one line per block, and drops the syntax', () => {
    const md = [
      '## Key Responsibilities',
      '',
      '-   Contribute to **design** decisions.',
      '-   Mentor juniors.',
      '',
      '1.  One',
      '2.  Two',
      '    -   nested',
    ].join('\n');
    expect(markdownToText(md)).toBe(
      'Key Responsibilities\nContribute to design decisions.\nMentor juniors.\nOne\nTwo\nnested',
    );
  });

  it('turns escapes back into the characters they stand for', () => {
    expect(markdownToText('snake\\_case, \\* star, 1\\. not a list')).toBe(
      'snake_case, * star, 1. not a list',
    );
  });

  it('keeps a hard break as a line and a link as its text alone', () => {
    expect(markdownToText('Line one  \nLine two [apply](https://x.test/?utm=1)')).toBe(
      'Line one\nLine two apply',
    );
  });

  it('drops images and keeps code and literal markup as text', () => {
    expect(
      markdownToText('![logo](x.png)\n\n```js\nconst a = 1;\n```\n\np95 < 300ms <b>x</b>'),
    ).toBe('const a = 1;\np95 < 300ms <b>x</b>');
  });

  // Why simhash reads this and not the markdown: a list's numbers are words to the tokenizer,
  // so the same posting would fingerprint differently on a board that numbers it.
  it('fingerprints a numbered list the same as a bulleted one', () => {
    const numbered = '1.  Build React interfaces\n2.  Write the tests\n3.  Review pull requests';
    const bulleted = '-   Build React interfaces\n-   Write the tests\n-   Review pull requests';
    expect(computeSimhash(markdownToText(numbered))).toBe(computeSimhash(markdownToText(bulleted)));
    expect(computeSimhash(numbered)).not.toBe(computeSimhash(bulleted));
  });
});
