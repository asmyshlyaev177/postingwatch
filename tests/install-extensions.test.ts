import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { unpackCrx } from '../scripts/install-extensions.js';

/** A CRX3 file around `zip`: the magic, version 3, and a 4-byte header the unpack skips. */
function crxOf(zip: Uint8Array): Buffer {
  const head = Buffer.alloc(16);
  head.write('Cr24', 0, 'ascii');
  head.writeUInt32LE(3, 4);
  head.writeUInt32LE(4, 8);
  return Buffer.concat([head, Buffer.from(zip)]);
}

const dirs: string[] = [];
const scratch = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-ext-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

// No `unzip`: Windows has none, and a Linux or macOS install may lack it too.
describe('unpackCrx', () => {
  it('writes the extension the CRX carries, subfolders included', () => {
    const out = path.join(scratch(), 'ext');
    const zip = zipSync({ 'manifest.json': strToU8('{"v":3}'), 'js/background.js': strToU8('x') });

    unpackCrx(crxOf(zip), out);

    expect(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')).toBe('{"v":3}');
    expect(fs.readFileSync(path.join(out, 'js', 'background.js'), 'utf8')).toBe('x');
  });

  it('refuses an entry that would land outside the extension folder', () => {
    const root = scratch();
    const zip = zipSync({ 'manifest.json': strToU8('{}'), '../escaped.txt': strToU8('x') });

    expect(() => unpackCrx(crxOf(zip), path.join(root, 'ext'))).toThrow(/escaped\.txt/);
    expect(fs.existsSync(path.join(root, 'escaped.txt'))).toBe(false);
    // Nothing at all, or the next install would skip a folder holding a manifest and nothing else.
    expect(fs.existsSync(path.join(root, 'ext', 'manifest.json'))).toBe(false);
  });
});
