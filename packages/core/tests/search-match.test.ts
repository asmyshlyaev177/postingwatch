import { describe, it, expect } from 'vitest';
import {
  compoundSpellings,
  matchesSearchTitle,
  SEARCH_MATCHES,
  searchQueries,
  toSearchMatch,
} from '#src/search-match.js';

describe('searchQueries', () => {
  it('searches once per title with "any", trimmed and blanks dropped', () => {
    expect(searchQueries([' Frontend ', '', 'React Developer'], 'any')).toEqual([
      'Frontend',
      'React Developer',
    ]);
  });

  it('searches once for every title together with "all"', () => {
    expect(searchQueries(['Senior', 'Firmware'], 'all')).toEqual(['Senior Firmware']);
  });

  it('searches nothing with no title, whichever the match', () => {
    for (const match of SEARCH_MATCHES) expect(searchQueries(['', ' '], match)).toEqual([]);
  });
});

describe('matchesSearchTitle', () => {
  it('passes a title holding one keyword with "any", case aside', () => {
    expect(matchesSearchTitle('Senior FRONTEND Engineer', ['frontend', 'react'], 'any')).toBe(true);
    expect(matchesSearchTitle('Account Executive', ['frontend', 'react'], 'any')).toBe(false);
  });

  it('needs every keyword with "all"', () => {
    expect(matchesSearchTitle('Senior Firmware Engineer', ['Senior', 'Firmware'], 'all')).toBe(
      true,
    );
    expect(matchesSearchTitle('Firmware Engineer', ['Senior', 'Firmware'], 'all')).toBe(false);
  });

  it('counts a title word of three letters or fewer only as a whole word', () => {
    expect(matchesSearchTitle('Linux Engineer', ['ux'], 'any')).toBe(false);
    expect(matchesSearchTitle('UX Designer', ['ux'], 'any')).toBe(true);
    expect(matchesSearchTitle('Storage Engineer', ['rag'], 'any')).toBe(false);
    expect(matchesSearchTitle('Senior PMs wanted', ['pm'], 'any')).toBe(true);
  });

  it('reads a compound closed, spaced or hyphenated as one word, on either side', () => {
    for (const title of [
      'Front End Developer',
      'Senior Front-End Developer',
      'Frontend Developer',
    ]) {
      expect(matchesSearchTitle(title, ['Frontend'], 'any'), title).toBe(true);
    }
    expect(matchesSearchTitle('Frontend Developer', ['Front End'], 'any')).toBe(true);
    expect(matchesSearchTitle('Senior Full Stack Engineer', ['Fullstack', 'Senior'], 'all')).toBe(
      true,
    );
    expect(matchesSearchTitle('Back End Developer', ['Frontend'], 'any')).toBe(false);
  });

  it('passes nothing with no keyword: an empty "all" is not vacuously true', () => {
    for (const match of SEARCH_MATCHES)
      expect(matchesSearchTitle('Anything', [], match)).toBe(false);
  });
});

describe('compoundSpellings', () => {
  it('adds the spaced spelling of a compound written closed', () => {
    expect(compoundSpellings('Frontend')).toEqual(['Frontend', 'Front End']);
    expect(compoundSpellings('backend')).toEqual(['backend', 'Back End']);
    expect(compoundSpellings('FullStack')).toEqual(['FullStack', 'Full Stack']);
  });

  it('leaves every other keyword as it is', () => {
    for (const keyword of ['Front End', 'Full-Stack', 'React', 'Frontend Engineer', 'Frontstack']) {
      expect(compoundSpellings(keyword)).toEqual([keyword]);
    }
  });
});

describe('toSearchMatch', () => {
  it('reads the stored value whatever its case, and falls back to "any"', () => {
    expect(toSearchMatch('ALL ')).toBe('all');
    expect(toSearchMatch('any')).toBe('any');
    expect(toSearchMatch('both')).toBe('any');
    expect(toSearchMatch(undefined)).toBe('any');
  });
});
