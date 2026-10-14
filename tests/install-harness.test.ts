import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { START_PATTERN } from './install/real-fetch.js';

// The install tests stop PostingWatch by its command line, and run for an hour per OS: a `start` script
// that no longer matches failed there, after the Ctrl+C step left the API up (2026-10-11).
describe('the install tests', () => {
  it('stop PostingWatch by a pattern that matches what `pnpm start` runs', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'),
    );
    expect(pkg.scripts.start).toMatch(new RegExp(START_PATTERN));
  });
});
