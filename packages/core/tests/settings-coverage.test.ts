import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  process.env.SETTINGS_FILE = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-coverage-${process.pid}.jsonc`;
});

const { SETTINGS, SETTING_KEYS, readSettingsFromEnv } = await import('#src/settings-registry.js');
const { settings } = await import('#src/settings-schema.js');

// Set by a test or the e2e harness to point a sender or the sweep at a stand-in, never by an install.
const TEST_ONLY = new Set(['TELEGRAM_API_BASE', 'GOOGLE_SEARCH_URL', 'SEARCH_PACE_SCALE']);

describe('the settings registry', () => {
  it('is the only place config reads a setting from the environment', () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '../src/config.ts'), 'utf8');
    const read = [...source.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]);
    expect(read.filter((key) => !TEST_ONLY.has(key))).toEqual([]);
  });

  it('gives every setting its own key in the file', () => {
    const envKeys = SETTING_KEYS.map((key) => SETTINGS[key].env);
    expect(new Set(envKeys).size).toBe(envKeys.length);
  });

  it('ships defaults the form would accept', () => {
    expect(settings.safeParse(readSettingsFromEnv({})).error).toBeUndefined();
  });
});
