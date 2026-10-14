import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isMainModule } from '../scripts/is-main-module.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A script file, the way Node names its module: by the real path. */
function makeScript(): { file: string; url: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-main-')));
  dirs.push(dir);
  const file = path.join(dir, 'script.ts');
  fs.writeFileSync(file, '');
  return { file, url: pathToFileURL(file).href };
}

describe('isMainModule', () => {
  it('is true for the script Node was asked to run', () => {
    const { file, url } = makeScript();
    expect(isMainModule(url, file)).toBe(true);
  });

  // Windows creates symlinks only with Developer Mode or elevation.
  it.skipIf(process.platform === 'win32')(
    'is true when that script was run through a symlink',
    () => {
      const { file, url } = makeScript();
      const link = path.join(path.dirname(file), 'linked.ts');
      fs.symlinkSync(file, link);
      expect(isMainModule(url, link)).toBe(true);
    },
  );

  it('is false for a script another one imported, and when there is no entry at all', () => {
    const { url } = makeScript();
    const other = makeScript();
    expect(isMainModule(url, other.file)).toBe(false);
    expect(isMainModule(url, undefined)).toBe(false);
    expect(isMainModule(url, path.join(os.tmpdir(), 'no-such-script.ts'))).toBe(false);
  });
});
