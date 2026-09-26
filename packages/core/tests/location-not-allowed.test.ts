import { describe, it, expect } from 'vitest';
import { isLocationNotAllowed } from '#src/utils.js';

describe('isLocationNotAllowed', () => {
  it('rejects a hybrid or on-site posting that names none of the allowed places', () => {
    expect(isLocationNotAllowed('London Area, United Kingdom', 'hybrid', ['tbilisi'])).toBe(true);
    expect(isLocationNotAllowed('Berlin', 'on-site', ['tbilisi', 'georgia'])).toBe(true);
  });

  it('keeps one that names an allowed place, in any case', () => {
    expect(isLocationNotAllowed('Tbilisi, Georgia', 'hybrid', ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed('Batumi, Georgia', 'on-site', ['Georgia'])).toBe(false);
  });

  it('leaves remote and unknown work types, an unknown place and an empty list alone', () => {
    expect(isLocationNotAllowed('London', 'remote', ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed('London', null, ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed('', 'hybrid', ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed(null, 'hybrid', ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed('London', 'hybrid', [])).toBe(false);
  });
});
