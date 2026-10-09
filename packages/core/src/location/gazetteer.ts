// Countries and their subdivisions, no city list: the browser extension bundles this.
import countries from 'i18n-iso-countries';
import enLocale from 'i18n-iso-countries/langs/en.json' with { type: 'json' };
import iso31662 from 'iso-3166-2';

countries.registerLocale(enLocale);

/** Case, accents, dots and hyphens dropped: "U.S." is "us", "Île-de-France" "ile de france". */
export function fold(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[.’']/g, '')
    .replace(/[-_–]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// What postings write that ISO's English names miss, seen in the store 2026-09-19..10-03.
// Whole language packs are not loaded: "Island" is Iceland in Danish, "Columbia" Colombia in Romanian.
const COUNTRY_ALIASES: Record<string, string> = {
  us: 'US',
  usa: 'US',
  'estados unidos': 'US',
  'etats unis': 'US',
  uk: 'GB',
  'great britain': 'GB',
  britain: 'GB',
  uae: 'AE',
  ksa: 'SA',
  holland: 'NL',
  nederland: 'NL',
  hongkong: 'HK',
  turkiye: 'TR',
  brasil: 'BR',
  espana: 'ES',
  italia: 'IT',
  deutschland: 'DE',
  schweiz: 'CH',
  suisse: 'CH',
  osterreich: 'AT',
  norge: 'NO',
  sverige: 'SE',
  suomi: 'FI',
  danmark: 'DK',
  polska: 'PL',
  cesko: 'CZ',
  'ceska republika': 'CZ',
  magyarorszag: 'HU',
  maroc: 'MA',
  'viet nam': 'VN',
  // ISO's English names are the formal ones: "Syrian Arab Republic", "Brunei Darussalam".
  syria: 'SY',
  laos: 'LA',
  brunei: 'BN',
  macedonia: 'MK',
  swaziland: 'SZ',
  'dr congo': 'CD',
  drc: 'CD',
  vatican: 'VA',
  korea: 'KR',
  россия: 'RU',
  украина: 'UA',
  україна: 'UA',
  日本: 'JP',
  中国: 'CN',
  대한민국: 'KR',
  한국: 'KR',
  مصر: 'EG',
  ประเทศไทย: 'TH',
  საქართველო: 'GE',
};

const countryByName = new Map<string, string>();
for (const [code, names] of Object.entries(countries.getNames('en', { select: 'all' }))) {
  for (const name of names as string[]) {
    countryByName.set(fold(name), code);
    // "Moldova, Republic of" is written "Moldova".
    const comma = name.indexOf(',');
    if (comma > 0) countryByName.set(fold(name.slice(0, comma)), code);
  }
}
for (const [alias, code] of Object.entries(COUNTRY_ALIASES)) countryByName.set(fold(alias), code);

// Cities postings abbreviate; GeoNames files these beside the airport codes the build drops.
const CITY_ALIASES: Record<string, string> = { nyc: 'US' };

export const placeAliasCountry = (name: string): string | null => CITY_ALIASES[fold(name)] ?? null;

/** The country a whole name means: "Germany", "USA", "Brasil", "日本". */
export const countryNamed = (name: string): string | null => countryByName.get(fold(name)) ?? null;

/** The English name of an ISO code, as an allowed place is stored. */
export const countryNameOf = (code: string): string | null => countries.getName(code, 'en') ?? null;

/** A code as written, uppercase only: "IN", "USA". English words ("and", "can") never read as codes. */
export function countryCoded(token: string): string | null {
  if (!/^[A-Z]{2,3}$/.test(token)) return null;
  if (token.length === 3) return countries.alpha3ToAlpha2(token) ?? null;
  return countries.isValid(token) ? token : null;
}

export interface Subdivision {
  country: string;
  name: string;
  /** ISO-3166-2 without the country: "GA", "KA", "NH". */
  code: string;
}

const subdivisionsByName = new Map<string, Subdivision[]>();
const subdivisionsByCode = new Map<string, Subdivision[]>();
const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  map.set(key, [...(map.get(key) ?? []), value]);
};
for (const [country, data] of Object.entries(iso31662.data)) {
  for (const [full, sub] of Object.entries(data.sub)) {
    const entry = { country, name: sub.name, code: full.slice(country.length + 1) };
    push(subdivisionsByName, fold(sub.name), entry);
    push(subdivisionsByCode, entry.code, entry);
  }
}

export const subdivisionsNamed = (name: string): Subdivision[] =>
  subdivisionsByName.get(fold(name)) ?? [];

/** Uppercase only, as postings write state codes: "CA", "KA". */
export const subdivisionsCoded = (token: string): Subdivision[] =>
  /^[A-Z0-9]{1,3}$/.test(token) ? (subdivisionsByCode.get(token) ?? []) : [];
