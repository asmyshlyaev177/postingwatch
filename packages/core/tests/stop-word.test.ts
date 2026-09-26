import { describe, it, expect } from 'vitest';
import { matchesStopWord } from '#src/utils.js';

describe('matchesStopWord', () => {
  it('returns null when stopWords is empty', () => {
    expect(matchesStopWord('Java Developer', [])).toBeNull();
  });

  it('returns null for empty title', () => {
    expect(matchesStopWord('', ['java'])).toBeNull();
  });

  it('matches a plain word (case-insensitive)', () => {
    expect(matchesStopWord('Senior Java Developer', ['java'])).toBe('java');
    expect(matchesStopWord('Senior JAVA Developer', ['java'])).toBe('java');
    expect(matchesStopWord('Senior Java Developer', ['Java'])).toBe('Java');
  });

  it('does not match substring inside a longer word', () => {
    expect(matchesStopWord('JavaScript Engineer', ['java'])).toBeNull();
    expect(matchesStopWord('JavaFX Developer', ['java'])).toBeNull();
    expect(matchesStopWord('Javadoc Writer', ['java'])).toBeNull();
  });

  it('matches when separated by slash', () => {
    expect(matchesStopWord('Java/Kotlin Developer', ['java'])).toBe('java');
    expect(matchesStopWord('Kotlin/Java Developer', ['java'])).toBe('java');
  });

  it('matches when separated by hyphen', () => {
    expect(matchesStopWord('Senior-Java-Dev', ['java'])).toBe('java');
  });

  it('matches at start of string', () => {
    expect(matchesStopWord('Java Developer', ['java'])).toBe('java');
  });

  it('matches at end of string', () => {
    expect(matchesStopWord('Developer Java', ['java'])).toBe('java');
  });

  it('matches stop word with leading special char (.Net)', () => {
    expect(matchesStopWord('Senior .Net Developer', ['.Net'])).toBe('.Net');
    expect(matchesStopWord('.Net Engineer', ['.Net'])).toBe('.Net');
  });

  it('does not match .Net inside ASP.Net (alphanumeric before dot)', () => {
    expect(matchesStopWord('ASP.Net Developer', ['.Net'])).toBeNull();
  });

  it('returns the first matching stop word', () => {
    expect(matchesStopWord('PHP Developer', ['java', 'php', 'cobol'])).toBe('php');
  });

  it('returns null when no stop word matches', () => {
    expect(matchesStopWord('TypeScript Engineer', ['java', 'php'])).toBeNull();
  });

  it('matches stop word containing regex special chars', () => {
    expect(matchesStopWord('C++ Developer', ['C++'])).toBe('C++');
    expect(matchesStopWord('C# Engineer', ['C#'])).toBe('C#');
  });

  it('does not match C++ inside a word boundary violation', () => {
    expect(matchesStopWord('SomeC++Thing', ['C++'])).toBeNull();
  });

  it('matches with parentheses as boundary', () => {
    expect(matchesStopWord('Engineer (Java)', ['java'])).toBe('java');
  });

  it('matches with comma as boundary', () => {
    expect(matchesStopWord('Java, Kotlin', ['java'])).toBe('java');
  });
});
