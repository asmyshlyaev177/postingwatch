import { describe, it, expect } from 'vitest';
import { placeVerdicts } from '#src/location/place-verdicts.js';

// The pairing the extension's covers go by: the allowed reading beside the excluded one, per place.
describe('placeVerdicts', () => {
  it('reads each place against both lists, in the order asked', () => {
    expect(
      placeVerdicts(['Tbilisi, Georgia', 'Mumbai, India', 'EMEA'], ['Georgia'], ['India']),
    ).toEqual([
      { place: 'Tbilisi, Georgia', allowed: 'allowed', excluded: 'not-excluded' },
      { place: 'Mumbai, India', allowed: 'not-allowed', excluded: 'excluded' },
      { place: 'EMEA', allowed: 'uncertain', excluded: 'not-excluded' },
    ]);
  });

  it('excludes nothing with an empty excluded list, and allows nothing certain with an empty allowed one', () => {
    expect(placeVerdicts(['Mumbai, India'], [], [])).toEqual([
      { place: 'Mumbai, India', allowed: 'not-allowed', excluded: 'not-excluded' },
    ]);
  });

  it('answers an empty list with an empty list', () => {
    expect(placeVerdicts([], ['Georgia'], ['India'])).toEqual([]);
  });
});
