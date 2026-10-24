/**
 * CRX3 files from Google's update server, unpacked into data/extensions/<id>/,
 * where launchVisibleBrowser finds them via --load-extension. Run once.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { isMainModule } from './is-main-module.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXT_DIR = path.join(root, 'data', 'extensions');

const EXTENSIONS = [
  { id: 'eiadekoaikejlgdbkbdfeijglgfdalml', name: 'WebRTC Leak Prevent' },
  { id: 'facgnnelgcipeopfbjcajpaibhhdjgcp', name: 'Fingerprint Spoofer' },
  // Urban VPN Proxy (eppiocemhmnlbhjplcgkofciiegomcon) for monster.com is not listed: it would route
  // every site, LinkedIn's session included, through a residential-proxy vendor (handlers/CLAUDE.md).
];

const crxUrl = (id: string) =>
  `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=130.0.0.0&acceptformat=crx3&x=id%3D${id}%26installsource%3Dondemand%26uc`;

async function downloadCrx(id: string, name: string): Promise<Buffer> {
  console.log(`  downloading ${name}...`);
  const res = await fetch(crxUrl(id));
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading extension ${id}`);
  return Buffer.from(await res.arrayBuffer());
}

function extractZip(crx: Buffer): Buffer {
  // CRX3 layout: magic(4) + version uint32LE(4) + header_size uint32LE(4) + header(N) + ZIP
  const magic = crx.toString('ascii', 0, 4);
  if (magic !== 'Cr24') throw new Error(`Not a CRX file (magic: ${magic})`);
  const version = crx.readUInt32LE(4);
  if (version !== 3) throw new Error(`Unsupported CRX version ${version} — expected 3`);
  const headerSize = crx.readUInt32LE(8);
  return crx.subarray(12 + headerSize);
}

/** Writes the extension a CRX3 file carries into `outDir`, in Node: Windows has no `unzip`. */
export function unpackCrx(crx: Buffer, outDir: string): void {
  const entries = Object.entries(unzipSync(extractZip(crx))).map(([name, data]) => {
    const target = path.resolve(outDir, name);
    const inside = path.relative(path.resolve(outDir), target);
    // An entry naming ../ or an absolute path writes outside the folder; unzip refused those too.
    if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
      throw new Error(`${name} would land outside ${outDir}`);
    }
    return { name, target, data };
  });
  // Checked before anything is written: a half-written folder with a manifest reads as installed.
  for (const { name, target, data } of entries) {
    if (name.endsWith('/')) {
      fs.mkdirSync(target, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
}

async function main(): Promise<void> {
  fs.mkdirSync(EXT_DIR, { recursive: true });
  for (const ext of EXTENSIONS) {
    const outDir = path.join(EXT_DIR, ext.id);
    if (fs.existsSync(path.join(outDir, 'manifest.json'))) {
      console.log(`[skip] ${ext.name} — already installed at ${outDir}`);
      continue;
    }
    console.log(`[install] ${ext.name} (${ext.id})`);
    unpackCrx(await downloadCrx(ext.id, ext.name), outDir);
    console.log(`[done] ${ext.name} → ${outDir}`);
  }
}

if (isMainModule(import.meta.url)) await main();
