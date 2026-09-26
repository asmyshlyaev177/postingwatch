import { describe, it, expect } from 'vitest';
import { isWorkTypeMismatch } from '#src/utils.js';

describe('isWorkTypeMismatch', () => {
  it('accepts any work type, unknown included, when none is selected', () => {
    expect(isWorkTypeMismatch('on-site', [])).toBe(false);
    expect(isWorkTypeMismatch(null, [], true)).toBe(false);
  });

  it('rejects a work type that is not selected', () => {
    expect(isWorkTypeMismatch('remote', ['remote', 'hybrid'])).toBe(false);
    expect(isWorkTypeMismatch('on-site', ['remote', 'hybrid'])).toBe(true);
  });

  it('keeps an unknown work type unless the site always shows one', () => {
    expect(isWorkTypeMismatch(null, ['remote'])).toBe(false);
    expect(isWorkTypeMismatch(null, ['remote'], true)).toBe(true);
  });
});
