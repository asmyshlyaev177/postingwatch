import { describe, it, expect } from 'vitest';
import { matchesBlacklistedCompany } from '#src/utils.js';

describe('matchesBlacklistedCompany', () => {
  it('returns null when blacklist is empty', () => {
    expect(matchesBlacklistedCompany('Acme Corp', [])).toBeNull();
  });

  it('returns null for undefined/empty company', () => {
    expect(matchesBlacklistedCompany(undefined, ['acme'])).toBeNull();
    expect(matchesBlacklistedCompany('', ['acme'])).toBeNull();
  });

  it('matches a plain name (case-insensitive)', () => {
    expect(matchesBlacklistedCompany('Globex', ['globex'])).toBe('globex');
    expect(matchesBlacklistedCompany('GLOBEX', ['Globex'])).toBe('Globex');
  });

  it('matches names containing whitespace', () => {
    expect(matchesBlacklistedCompany('Acme Corp', ['Acme Corp'])).toBe('Acme Corp');
    expect(matchesBlacklistedCompany('Acme Corp Inc', ['Acme Corp'])).toBe('Acme Corp');
  });

  it('is whitespace-insensitive on both sides', () => {
    expect(matchesBlacklistedCompany('Acme  Corp', ['Acme Corp'])).toBe('Acme Corp');
    expect(matchesBlacklistedCompany('Acme Corp', ['Acme  Corp'])).toBe('Acme  Corp');
    expect(matchesBlacklistedCompany('  Acme Corp  ', ['Acme Corp'])).toBe('Acme Corp');
  });

  it('does not match a substring inside a longer word', () => {
    expect(matchesBlacklistedCompany('Acmecorp', ['Acme'])).toBeNull();
    expect(matchesBlacklistedCompany('Globexity', ['Globex'])).toBeNull();
  });

  it('matches at word boundaries', () => {
    expect(matchesBlacklistedCompany('The Initech Company', ['Initech'])).toBe('Initech');
  });

  it('returns the first matching entry', () => {
    expect(matchesBlacklistedCompany('Initech', ['Globex', 'Initech', 'Acme'])).toBe('Initech');
  });

  it('returns null when nothing matches', () => {
    expect(matchesBlacklistedCompany('Umbrella', ['Globex', 'Acme'])).toBeNull();
  });

  it('ignores blank blacklist entries', () => {
    expect(matchesBlacklistedCompany('Acme', ['   ', ''])).toBeNull();
  });
});
