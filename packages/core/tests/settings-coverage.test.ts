import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  process.env.SETTINGS_FILE = `${process.env.TMPDIR ?? '/tmp'}/jobbot-coverage-${process.pid}.jsonc`;
});

const { ENV_KEYS } = await import('#src/settings.js');

// Set by a test or the e2e harness to point a sender or the sweep at a stand-in, never by an install.
const TEST_ONLY = new Set(['TELEGRAM_API_BASE', 'GOOGLE_SEARCH_URL']);

describe('settings.jsonc holds every key config reads', () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, '../src/config.ts'), 'utf8');
  const read = new Set([...source.matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]));
  const known = new Set(Object.values(ENV_KEYS));

  it('names each key config.ts reads, bar the test stand-ins', () => {
    expect([...read].filter((key) => !known.has(key) && !TEST_ONLY.has(key))).toEqual([]);
  });

  it('reads every key it names, so no setting is dead', () => {
    expect([...known].filter((key) => !read.has(key))).toEqual([]);
  });
});
