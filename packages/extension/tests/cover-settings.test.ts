import { describe, it, expect } from 'vitest';
import type { SettingsView } from '@postingwatch/api/contract';
import { pickCoverSettings } from '#src/scripts/shared.js';

describe('pickCoverSettings', () => {
  const view: Partial<SettingsView> = {
    workTypes: ['remote'],
    allowedLocations: ['tbilisi'],
    excludedLocations: ['india', 'bengaluru'],
    blacklistedCompanies: ['Globex'],
    keywords: ['react'],
  };

  it('keeps every setting a card is covered by, and nothing else', () => {
    expect(pickCoverSettings(view)).toEqual({
      workTypes: ['remote'],
      allowedLocations: ['tbilisi'],
      excludedLocations: ['india', 'bengaluru'],
      blacklistedCompanies: ['Globex'],
    });
  });

  // The service worker then keeps the settings it last stored, as it does when the API is down.
  it('takes nothing from an answer missing one', () => {
    expect(pickCoverSettings({ ...view, excludedLocations: undefined })).toBeNull();
    expect(pickCoverSettings({})).toBeNull();
  });
});
