import { describe, it, expect } from 'vitest';
import { countDistinctKeywords, findKeywords } from '#src/utils.js';

/** The list settings.jsonc held on 2026-09-28: spellings of one technology side by side. */
const LIST = [
  'react.js',
  'react',
  'next.js',
  'nextjs',
  'frontend',
  'front-end',
  'typescript',
  'javascript',
  'TypeScript',
  'web developer',
];

describe('findKeywords', () => {
  it('counts one technology once, however many of its spellings the list holds', () => {
    expect(findKeywords('Senior React.js engineer: React hooks, React Query.', LIST)).toEqual([
      'react.js',
    ]);
    expect(findKeywords('NextJS, or Next.js as the docs spell it', LIST)).toEqual(['next.js']);
    expect(findKeywords('A front-end role on our frontend platform', LIST)).toEqual(['frontend']);
    expect(findKeywords('TypeScript everywhere', LIST)).toEqual(['typescript']);
  });

  it('counts different technologies apart', () => {
    expect(findKeywords('React, TypeScript and a little JavaScript', LIST)).toEqual([
      'react',
      'typescript',
      'javascript',
    ]);
    // Before + and # were kept, both keys were "c" and a C# role counted as C++.
    expect(findKeywords('C++ services with a C# admin tool', ['c++', 'c#'])).toEqual(['c++', 'c#']);
  });

  it('keeps apart keywords that only share letters', () => {
    expect(findKeywords('Java services, JavaScript UI', ['java', 'javascript'])).toEqual([
      'java',
      'javascript',
    ]);
    expect(findKeywords('Plain JS, no framework', ['node.js', 'js'])).toEqual(['js']);
  });

  // With MIN_KEYWORDS=2 these read as two keywords and passed a posting that held one.
  it('counts a keyword found only inside a longer one as that longer one', () => {
    expect(findKeywords('JavaScript developer', ['java', 'javascript'])).toEqual(['javascript']);
    expect(findKeywords('Node.js, also written Nodejs', ['node.js', 'nodejs', 'js'])).toEqual([
      'node.js',
    ]);
    // A keyword the prose runs into still counts, as it did before MIN_KEYWORDS: "ReactJS".
    expect(findKeywords('ReactJS developer', ['react', 'typescript'])).toEqual(['react']);
  });

  it('finds nothing in a page holding no keyword', () => {
    expect(findKeywords('Plumber wanted in Denver', LIST)).toEqual([]);
  });

  // The gate was `keywords.some(includes)` until MIN_KEYWORDS, and 1, the default, must keep it.
  it('finds a keyword wherever one is a substring, and only there', () => {
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    // Few letters, so keywords overlap and contain each other often.
    const word = (max: number) =>
      Array.from({ length: 1 + next(max) }, () => 'abc.'[next(4)]).join('');
    for (let run = 0; run < 2000; run++) {
      const text = word(24);
      const keywords = Array.from({ length: 1 + next(4) }, () => word(4));
      const isAny = keywords.some((k) => text.includes(k));
      expect(findKeywords(text, keywords).length > 0, `${text} ${keywords.join('|')}`).toBe(isAny);
    }
  });
});

describe('countDistinctKeywords', () => {
  it('counts spellings of one technology once', () => {
    expect(countDistinctKeywords(LIST)).toBe(6);
    expect(countDistinctKeywords(['react', 'react.js', 'typescript'])).toBe(2);
    expect(countDistinctKeywords([])).toBe(0);
  });
});
