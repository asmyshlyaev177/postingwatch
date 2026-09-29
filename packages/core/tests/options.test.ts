import { describe, it, expect, vi } from 'vitest';

vi.mock('#src/debug.js', () => ({ log: vi.fn(), logEvent: vi.fn() }));

const { supportedLanguages } = await import('#src/language.js');
const { gazetteerNames } = await import('#src/location/gazetteer-names.js');

describe('supportedLanguages', () => {
  it('names the languages the detectors here can actually report', () => {
    const languages = supportedLanguages();
    for (const name of ['English', 'Russian', 'German', 'Spanish', 'Japanese']) {
      expect(languages).toContain(name);
    }
  });

  it('offers the spelling the allow-list is matched against', () => {
    // isAllowedLanguage lowercases both sides and compares to iso-639-3 names,
    // so an offered value that is not one of those can never match.
    expect(supportedLanguages().every((name) => name === name.trim() && name.length > 0)).toBe(
      true,
    );
    expect(supportedLanguages()).not.toContain('');
  });

  it('is sorted and free of duplicates, so the list reads as one', () => {
    const languages = supportedLanguages();
    expect(new Set(languages).size).toBe(languages.length);
    expect([...languages].sort((a, b) => a.localeCompare(b))).toEqual(languages);
  });
});

describe('gazetteerNames', () => {
  const names = gazetteerNames();

  // The default ISO spelling is "Russian Federation"; no posting says that.
  it('uses the name a posting would write, not the formal one', () => {
    for (const name of ['Russia', 'United States', 'Czechia', 'Iran']) {
      expect(names).toContain(name);
    }
    expect(names).not.toContain('Russian Federation');
  });

  it('carries subdivisions and sizeable cities, not only countries', () => {
    expect(names).toContain('Tbilisi');
    expect(names).toContain('Karnataka');
    expect(names).toContain('Warsaw');
  });

  it('leaves out the villages: a suggestion list is not a gazetteer dump', () => {
    expect(names.length).toBeLessThan(20_000);
  });
});
