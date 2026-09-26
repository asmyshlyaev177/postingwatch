/**
 * CRX3 files from Google's update server, unpacked into data/extensions/<id>/,
 * where launchVisibleBrowser finds them via --load-extension. Run once.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXT_DIR = path.join(root, 'data', 'extensions');

const EXTENSIONS = [
  { id: 'eiadekoaikejlgdbkbdfeijglgfdalml', name: 'WebRTC Leak Prevent' },
  { id: 'facgnnelgcipeopfbjcajpaibhhdjgcp', name: 'Fingerprint Spoofer' },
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

fs.mkdirSync(EXT_DIR, { recursive: true });

for (const ext of EXTENSIONS) {
  const outDir = path.join(EXT_DIR, ext.id);
  if (fs.existsSync(path.join(outDir, 'manifest.json'))) {
    console.log(`[skip] ${ext.name} — already installed at ${outDir}`);
    continue;
  }
  console.log(`[install] ${ext.name} (${ext.id})`);
  const crx = await downloadCrx(ext.id, ext.name);
  const zip = extractZip(crx);
  const tmpZip = path.join(EXT_DIR, `${ext.id}.zip`);
  fs.writeFileSync(tmpZip, zip);
  fs.mkdirSync(outDir, { recursive: true });
  execSync(`unzip -o "${tmpZip}" -d "${outDir}"`, { stdio: 'inherit' });
  fs.unlinkSync(tmpZip);
  console.log(`[done] ${ext.name} → ${outDir}`);
}
