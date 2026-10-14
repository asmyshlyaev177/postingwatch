/**
 * Writes packages/core/src/location/cities.tsv from GeoNames: every city of
 * 15,000 people or more, with the names postings use for it. Run to refresh it:
 *
 *   pnpm tsx scripts/build-cities.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { toCountryCode } from '@postingwatch/core/location/country-resolve';
import { isMainModule } from './is-main-module.js';

const DUMP = 'https://download.geonames.org/export/dump';
const OUT = path.join(import.meta.dirname, '../packages/core/src/location/cities.tsv');
// Native-script names cost a third of the file; postings use them for big cities only.
const MIN_NATIVE_NAME_POPULATION = 100_000;
const LATIN_NAME = /^[\p{Script=Latin}\p{M}\s'’.\-()]+$/u;
const CODE = /^[A-Z0-9]{2,4}$/;

async function download(file: string): Promise<Uint8Array> {
  const res = await fetch(`${DUMP}/${file}`, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Lowercase Latin alternates are GeoNames' machine transliterations, the source of most false matches. */
function keepsAlternate(name: string, population: number): boolean {
  if (name.length < 3 || CODE.test(name) || /[\d,|]/.test(name)) return false;
  if (LATIN_NAME.test(name)) return /^\p{Lu}/u.test(name);
  return population >= MIN_NATIVE_NAME_POPULATION && !/\p{Script=Latin}/u.test(name);
}

const fold = (s: string): string => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** Names that already mean something else: another city's own name, a country's or a region's. */
const isTaken = (name: string, cityNames: Set<string>): boolean =>
  cityNames.has(fold(name)) || toCountryCode(name) !== null;

/** One TSV row: name, country, admin-1 name, admin-1 code, population, alternate names. */
function cityRow(f: string[], admin1: Map<string, string>, cityNames: Set<string>): string {
  const [name, ascii, alternates, country, admin1Code] = [f[1], f[2], f[3], f[8], f[10]];
  const population = Number(f[14]);
  // Warner Robins was once "York", Macon "Troy": an old name another city still bears misleads.
  const names = [ascii, ...alternates.split(',')].filter(
    (n) => keepsAlternate(n, population) && (fold(n) === fold(name) || !isTaken(n, cityNames)),
  );
  const unique = [...new Set(names)].filter((n) => n !== name);
  const region = admin1.get(`${country}.${admin1Code}`) ?? '';
  return [name, country, region, admin1Code, population, unique.join('|')].join('\t');
}

async function main(): Promise<void> {
  const [zip, admin1Text] = await Promise.all([
    download('cities15000.zip'),
    download('admin1CodesASCII.txt'),
  ]);
  const admin1 = new Map(
    strFromU8(admin1Text)
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t').slice(0, 2) as [string, string]),
  );
  const cities = strFromU8(unzipSync(zip)['cities15000.txt'])
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'));
  const cityNames = new Set(cities.map((f) => fold(f[1])));
  const header = [
    `# GeoNames cities15000, ${new Date().toISOString().slice(0, 10)}, CC BY 4.0 (https://www.geonames.org)`,
    '# name, country, admin-1 name, admin-1 code, population, alternate names (|)',
  ];
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const rows = cities.map((c) => cityRow(c, admin1, cityNames));
  fs.writeFileSync(OUT, [...header, ...rows].join('\n') + '\n');
  console.log(`${cities.length} cities → ${OUT}`);
}

if (isMainModule(import.meta.url)) await main();
