import { describe, it, expect } from 'vitest';
import { acceptedWorkTypes, isWorkTypeMismatch } from '#src/utils.js';

describe('isWorkTypeMismatch', () => {
  it('accepts any work type, unknown included, when none is selected', () => {
    expect(isWorkTypeMismatch(['on-site'], [])).toBe(false);
    expect(isWorkTypeMismatch([], [], true)).toBe(false);
  });

  it('rejects a posting none of whose work types is selected', () => {
    expect(isWorkTypeMismatch(['remote'], ['remote', 'hybrid'])).toBe(false);
    expect(isWorkTypeMismatch(['on-site'], ['remote', 'hybrid'])).toBe(true);
  });

  // Wellfound "Onsite or remote" must match a remote search and an on-site one.
  it('keeps a posting that offers any selected work type', () => {
    expect(isWorkTypeMismatch(['on-site', 'remote'], ['remote'])).toBe(false);
    expect(isWorkTypeMismatch(['on-site', 'remote'], ['on-site'])).toBe(false);
    expect(isWorkTypeMismatch(['hybrid', 'on-site'], ['remote'])).toBe(true);
  });

  it('keeps an unknown work type unless the site always shows one', () => {
    expect(isWorkTypeMismatch([], ['remote'])).toBe(false);
    expect(isWorkTypeMismatch([], ['remote'], true)).toBe(true);
  });
});

describe('acceptedWorkTypes', () => {
  it('keeps the work types the settings select, or all of them when none is selected', () => {
    expect(acceptedWorkTypes(['on-site', 'remote'], ['hybrid', 'on-site'])).toEqual(['on-site']);
    expect(acceptedWorkTypes(['on-site', 'remote'], [])).toEqual(['on-site', 'remote']);
  });
});
