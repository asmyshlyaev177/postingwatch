import { describe, it, expect } from 'vitest';
import { isLocationNotAllowed } from '#src/location/place-resolve.js';

describe('isLocationNotAllowed', () => {
  it('rejects a hybrid or on-site posting that names none of the allowed places', () => {
    expect(isLocationNotAllowed('London Area, United Kingdom', ['hybrid'], ['tbilisi'])).toBe(true);
    expect(isLocationNotAllowed('Berlin', ['on-site'], ['tbilisi', 'georgia'])).toBe(true);
    expect(isLocationNotAllowed('Berlin', ['hybrid', 'on-site'], ['georgia'])).toBe(true);
  });

  it('keeps one that names an allowed place, in any case', () => {
    expect(isLocationNotAllowed('Tbilisi, Georgia', ['hybrid'], ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed('Batumi, Georgia', ['on-site'], ['Georgia'])).toBe(false);
  });

  // "Remote worldwide, or on-site in London": the office's city binds nothing.
  it('binds no posting that may be taken remote', () => {
    expect(isLocationNotAllowed('London', ['remote'], ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed('London', ['on-site', 'remote'], ['tbilisi'])).toBe(false);
  });

  it('leaves unknown work types, an unknown place and an empty list alone', () => {
    expect(isLocationNotAllowed('London', [], ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed('', ['hybrid'], ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed(null, ['hybrid'], ['tbilisi'])).toBe(false);
    expect(isLocationNotAllowed('London', ['hybrid'], [])).toBe(false);
  });
});
