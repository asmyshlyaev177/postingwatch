// Offline gazetteer collapsing free-form locations to ISO-3166-1 alpha-2.
// Conservative: an ambiguous string resolves to nothing and the LLM takes it.
import countries from 'i18n-iso-countries';
import enLocale from 'i18n-iso-countries/langs/en.json' with { type: 'json' };
import iso31662 from 'iso-3166-2';
import { cityMapping } from 'city-timezones';

countries.registerLocale(enLocale);

/** Strip diacritics + lowercase so "Mahārāshtra" matches "maharashtra". */
function norm(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

// Country names (every alias) plus subdivision names, built once. Countries are
// written first, so "Georgia" resolves to GE rather than the US state.
const nameToCode = new Map<string, string>();
function indexName(name: string, code: string): void {
  const key = norm(name);
  if (key && !nameToCode.has(key)) nameToCode.set(key, code);
}
// select:'all' yields every registered alias ("Russia", "USA", "South Korea"…).
const allNames = countries.getNames('en', { select: 'all' }) as Record<string, string[]>;
for (const [code, names] of Object.entries(allNames)) {
  for (const name of names) {
    indexName(name, code);
    // The part before a comma too, so formal names resolve short: "Moldova,
    // Republic of" as "moldova". Korea's two forms collide; first wins.
    const comma = name.indexOf(',');
    if (comma > 0) indexName(name.slice(0, comma), code);
  }
}
for (const [cc, country] of Object.entries(iso31662.data)) {
  for (const sub of Object.values(country.sub)) {
    const key = norm(sub.name);
    if (key && !nameToCode.has(key)) nameToCode.set(key, cc);
  }
}

// These collide with country codes (CA, DE, IN, GA, LA…), so a trailing 2-letter
// token matching one reads as a US state. The ambiguous cases go to the LLM.
const US_STATE_ABBR = new Set(
  (
    'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO ' +
    'MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'
  ).split(' '),
);

const WORD = /\p{L}+/gu;

/**
 * Every alpha-2 code a string references: 3-letter codes, country and subdivision
 * names, and a trailing 2-letter code that is no US state. Empty = use the LLM.
 */
export function resolveLocationCountries(location: string): Set<string> {
  const codes = new Set<string>();
  if (!location) return codes;

  // Uppercase 3-letter ISO codes. Require uppercase so English words ("and" →
  // Andorra, "can" → Canada, "are" → UAE) are not misread as codes.
  for (const m of location.matchAll(WORD)) {
    const w = m[0];
    if (w.length === 3 && w === w.toUpperCase()) {
      const c = countries.alpha3ToAlpha2(w);
      if (c) codes.add(c);
    }
  }

  // Name / subdivision phrases (sliding window up to 3 words).
  const segments = location.split(/[,/()|\n·•]+/);
  for (const seg of segments) {
    const words = norm(seg).split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      for (let n = Math.min(3, words.length - i); n >= 1; n--) {
        const phrase = words.slice(i, i + n).join(' ');
        const code = nameToCode.get(phrase) ?? countries.getAlpha2Code(phrase, 'en') ?? null;
        if (code) {
          codes.add(code);
          i += n - 1;
          break;
        }
      }
    }
  }

  // Trailing 2-letter country code (address tail: "City, Region, US").
  const tail = location
    .split(/[,/()|\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  if (tail && /^[A-Z]{2}$/.test(tail) && !US_STATE_ABBR.has(tail) && countries.isValid(tail)) {
    codes.add(tail);
  }

  return codes;
}

/**
 * Lenient, for EXCLUDED_LOCATIONS the user typed: "us", "ind", "United States" or
 * a subdivision. Null for anything else, so a city stays a literal match.
 */
export function toCountryCode(entry: string): string | null {
  const e = entry.trim();
  if (!e) return null;
  const up = e.toUpperCase();
  if (e.length === 2 && countries.isValid(up)) return up;
  if (e.length === 3) {
    const c = countries.alpha3ToAlpha2(up);
    if (c) return c;
  }
  return nameToCode.get(norm(e)) ?? countries.getAlpha2Code(e, 'en') ?? null;
}

/** Cities below this are noise in a suggestion list; every tech hub clears it. */
const MIN_CITY_POPULATION = 100_000;

/** Countries, subdivisions and sizeable cities, for the settings autocomplete.
 *  `alias`: a posting says "Russia", never ISO's "Russian Federation". */
export function gazetteerNames(): string[] {
  const names = new Set<string>(Object.values(countries.getNames('en', { select: 'alias' })));
  for (const country of Object.values(iso31662.data) as Array<{
    sub?: Record<string, { name?: string }>;
  }>) {
    for (const sub of Object.values(country.sub ?? {})) {
      if (sub.name) names.add(sub.name);
    }
  }
  for (const city of cityMapping) {
    if ((city.pop ?? 0) >= MIN_CITY_POPULATION) names.add(city.city);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}
