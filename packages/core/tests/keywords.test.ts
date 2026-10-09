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

  // The gate is one keyword by default, so a keyword inside another word must not count.
  it('finds a keyword where it stands as a whole word, and only there', () => {
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    // Few letters, so keywords overlap and contain each other often.
    const word = (min: number, max: number) =>
      Array.from({ length: min + next(max - min + 1) }, () => 'abc. '[next(5)]).join('');
    const suffixed = (token: string, keyword: string) =>
      token.startsWith(keyword) && /^(s|\d+|\.?js)?$/.test(token.slice(keyword.length));
    for (let run = 0; run < 2000; run++) {
      const text = word(1, 24);
      const keywords = Array.from({ length: 1 + next(4) }, () => word(1, 4).replace(/[. ]/g, 'a'));
      const tokens = text.split(/[^a-z0-9]+/).filter(Boolean);
      const isAny = keywords.some((k) => tokens.some((t) => suffixed(t, k)));
      expect(findKeywords(text, keywords).length > 0, `${text} ${keywords.join('|')}`).toBe(isAny);
    }
  });

  it('counts a keyword only as a whole word, a plural, a version or a js spelling included', () => {
    const list = ['go', 'api', 'vue', 'c++', 'c#', 'ble', 'sast', 'lever', 'html', 'react'];
    expect(
      findKeywords('good at rapid revenue growth, able to leverage disaster recovery', list),
    ).toEqual([]);
    expect(findKeywords('Go services behind REST APIs; C++ and C# too', list)).toEqual([
      'go',
      'api',
      'c++',
      'c#',
    ]);
    expect(findKeywords('Vue.js, BLE stacks, SAST scans, HTML5 and ReactJS', list)).toEqual([
      'vue',
      'ble',
      'sast',
      'html',
      'react',
    ]);
  });
});

describe('countDistinctKeywords', () => {
  it('counts spellings of one technology once', () => {
    expect(countDistinctKeywords(LIST)).toBe(6);
    expect(countDistinctKeywords(['react', 'react.js', 'typescript'])).toBe(2);
    expect(countDistinctKeywords([])).toBe(0);
  });
});
