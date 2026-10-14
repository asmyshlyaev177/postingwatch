// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { moveOldStorageKeys } from '#src/lib/storage-rename.js';

afterEach(() => localStorage.clear());

describe('moving the jobbot: keys to postingwatch:', () => {
  it('moves every jobbot: key under the new prefix and drops the old one', () => {
    localStorage.setItem('jobbot:read', '[1,2]');
    localStorage.setItem('jobbot:setup-skipped', '1');
    localStorage.setItem('other', 'x');

    moveOldStorageKeys();

    expect(localStorage.getItem('postingwatch:read')).toBe('[1,2]');
    expect(localStorage.getItem('postingwatch:setup-skipped')).toBe('1');
    expect(localStorage.getItem('jobbot:read')).toBeNull();
    expect(localStorage.getItem('jobbot:setup-skipped')).toBeNull();
    expect(localStorage.getItem('other')).toBe('x');
  });

  it('keeps a value already under the new prefix', () => {
    localStorage.setItem('jobbot:read', '[1]');
    localStorage.setItem('postingwatch:read', '[9]');

    moveOldStorageKeys();

    expect(localStorage.getItem('postingwatch:read')).toBe('[9]');
    expect(localStorage.getItem('jobbot:read')).toBeNull();
  });
});
