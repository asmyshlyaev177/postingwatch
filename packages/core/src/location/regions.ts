// Region names postings hire by, mapped to the countries they cover: "EMEA" is
// not one place but forty. Adding one means its codes plus its ALIASES spellings.

// Hand-written because the npm datasets carry UN M49, which files Georgia and
// Turkey under Western Asia. "Remote, Europe" plainly means to include Tbilisi.

const codes = (s: string): string[] => s.trim().split(/\s+/);

const EU = codes(
  `AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE`,
);
const EFTA = codes(`IS LI NO CH`);
const MICRO = codes(`AD MC SM VA`);
const BALKANS = codes(`AL BA BG GR HR ME MK RO RS SI XK`);
const BALTICS = codes(`EE LV LT`);
const NORDICS = codes(`DK FI IS NO SE`);
const CAUCASUS = codes(`GE AM AZ`);
// Transcontinental countries a European posting is understood to include.
const EUROPE_EDGE = codes(`GB UA MD BY RS BA ME MK AL XK RU TR`);
const MIDDLE_EAST = codes(`AE BH CY EG IL IQ IR JO KW LB OM PS QA SA SY TR YE`);
const NORTH_AFRICA = codes(`DZ LY MA TN SD MR EG`);
const AFRICA = codes(`
  DZ AO BJ BW BF BI CV CM CF TD KM CD CG CI DJ EG GQ ER SZ ET GA GM GH GN GW KE
  LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG ZM ZW`);
const SOUTH_AMERICA = codes(`AR BO BR CL CO EC GY PY PE SR UY VE`);
const CENTRAL_AMERICA = codes(`BZ CR SV GT HN NI PA`);
const CARIBBEAN = codes(`AG BS BB CU DM DO GD HT JM KN LC VC TT PR`);
const NORTH_AMERICA = codes(`US CA MX`);
const LATAM = [...SOUTH_AMERICA, ...CENTRAL_AMERICA, 'MX', 'CU', 'DO', 'PR'];
const APAC = codes(`
  AU BD BN BT CN FJ HK ID IN JP KH KR LA LK MM MN MY NP NZ PG PH PK SG TH TW VN`);
const ASIA = codes(`
  AF AM AZ BH BD BT BN KH CN CY GE IN ID IR IQ IL JP JO KZ KW KG LA LB MY MV MN
  MM NP KP OM PK PS PH QA SA SG KR LK SY TW TJ TH TL TR TM AE UZ VN YE`);
const OCEANIA = codes(`AU NZ FJ PG SB VU WS TO KI FM MH NR PW TV`);
const CIS = codes(`AM AZ BY KZ KG MD RU TJ TM UZ UA GE`);

const EUROPE = [...EU, ...EFTA, ...MICRO, ...EUROPE_EDGE, ...CAUCASUS];

/** Region name → member countries. Keys are the canonical display names. */
const REGIONS: Record<string, string[]> = {
  Europe: EUROPE,
  EMEA: [...EUROPE, ...MIDDLE_EAST, ...AFRICA],
  EU: EU,
  EEA: [...EU, 'IS', 'LI', 'NO'],
  'Eastern Europe': [
    ...codes(`BY BG CZ HU MD PL RO RU SK UA`),
    ...BALTICS,
    ...BALKANS,
    ...CAUCASUS,
  ],
  'Central and Eastern Europe': [
    ...codes(`PL CZ SK HU SI HR RO BG UA MD BY`),
    ...BALTICS,
    ...BALKANS,
    ...CAUCASUS,
  ],
  'Western Europe': codes(`AT BE FR DE IE LI LU MC NL CH GB`),
  'Northern Europe': [...NORDICS, ...BALTICS, 'IE', 'GB'],
  'Southern Europe': codes(`AD ES GR IT MT PT SM VA HR SI BA ME MK AL RS XK CY`),
  Balkans: BALKANS,
  Nordics: NORDICS,
  Baltics: BALTICS,
  Benelux: codes(`BE NL LU`),
  DACH: codes(`DE AT CH`),
  Iberia: codes(`ES PT`),
  'UK & Ireland': codes(`GB IE`),
  CIS: CIS,
  Caucasus: CAUCASUS,
  'Middle East': MIDDLE_EAST,
  MENA: [...MIDDLE_EAST, ...NORTH_AFRICA],
  Africa: AFRICA,
  Asia: ASIA,
  APAC: APAC,
  ASEAN: codes(`BN KH ID LA MY MM PH SG TH VN`),
  ANZ: codes(`AU NZ`),
  Oceania: OCEANIA,
  'North America': NORTH_AMERICA,
  'South America': SOUTH_AMERICA,
  'Central America': CENTRAL_AMERICA,
  Caribbean: CARIBBEAN,
  LatAm: LATAM,
  Americas: [...NORTH_AMERICA, ...LATAM, ...CARIBBEAN],
};

/** Spellings postings use → canonical region name. Matched longest-first. */
const ALIASES: Record<string, string> = {
  europe: 'Europe',
  european: 'Europe',
  'europe/uk': 'Europe',
  emea: 'EMEA',
  eu: 'EU',
  'european union': 'EU',
  eea: 'EEA',
  'european economic area': 'EEA',
  'eastern europe': 'Eastern Europe',
  'east europe': 'Eastern Europe',
  cee: 'Central and Eastern Europe',
  'central and eastern europe': 'Central and Eastern Europe',
  'central & eastern europe': 'Central and Eastern Europe',
  'western europe': 'Western Europe',
  'west europe': 'Western Europe',
  'northern europe': 'Northern Europe',
  'southern europe': 'Southern Europe',
  balkans: 'Balkans',
  nordics: 'Nordics',
  'nordic countries': 'Nordics',
  scandinavia: 'Nordics',
  baltics: 'Baltics',
  'baltic states': 'Baltics',
  benelux: 'Benelux',
  dach: 'DACH',
  iberia: 'Iberia',
  'uk & ireland': 'UK & Ireland',
  'uk and ireland': 'UK & Ireland',
  'uk&i': 'UK & Ireland',
  cis: 'CIS',
  'post-soviet': 'CIS',
  caucasus: 'Caucasus',
  'south caucasus': 'Caucasus',
  'middle east': 'Middle East',
  mena: 'MENA',
  africa: 'Africa',
  'sub-saharan africa': 'Africa',
  asia: 'Asia',
  apac: 'APAC',
  'asia pacific': 'APAC',
  'asia-pacific': 'APAC',
  asean: 'ASEAN',
  anz: 'ANZ',
  'australia and new zealand': 'ANZ',
  oceania: 'Oceania',
  'north america': 'North America',
  namer: 'North America',
  'south america': 'South America',
  'central america': 'Central America',
  caribbean: 'Caribbean',
  latam: 'LatAm',
  'latin america': 'LatAm',
  amer: 'Americas',
  americas: 'Americas',
};

// Longest alias first so "eastern europe" wins over "europe".
const ALIAS_KEYS = Object.keys(ALIASES).sort((a, b) => b.length - a.length);

/** Phrases that mean "no geographic limit at all". */
const WORLDWIDE_RE =
  /\b(worldwide|world[- ]wide|global|globally|anywhere|international|any country|all countries|any time ?zone|all time ?zones|remote[- ]first)\b/i;

/**
 * How a company describes a borderless setup. Narrow on purpose: the noun must
 * be the company or team, since "distributed systems" is in half the postings.
 */
const DISTRIBUTED_RE =
  /\b(?:(?:globally|fully|geographically|world[- ]wide|international(?:ly)?)[- ]?)?distributed\s+(?:team|company|workforce|organi[sz]ation|org)\b|\basync[- ]first\b|\bfully\s+distributed\b|\bteam\s+spans?\s+\d+\+?\s+countries\b|\bpeople\s+in\s+\d+\+?\s+countries\b/i;

/**
 * "No geographic limit", stated outright ("Worldwide") or through a borderless
 * setup ("globally distributed team", "team spans 13 countries").
 */
export function isWorldwideRegion(text: string): boolean {
  return WORLDWIDE_RE.test(text) || DISTRIBUTED_RE.test(text);
}

/**
 * An unqualified "hire from anywhere" claim in a posting's BODY.
 *
 * Stricter than {@link isWorldwideRegion}: run over a whole description, it
 * refuses the qualified form, since "work from anywhere IN EUROPE" names a place.
 *
 * It can only WIDEN a verdict, never invent a restriction.
 */
const GLOBAL_CLAIM_RE = new RegExp(
  [
    // "work/hire/live from anywhere" — but not "... anywhere in <place>",
    // while still allowing "anywhere in the world".
    String.raw`\b(?:work|working|hire|hiring|live|based|employees?)\s+(?:from\s+)?anywhere\b(?!\s+in\s+(?!the\s+world\b))`,
    String.raw`\bfrom\s+anywhere\s+in\s+the\s+world\b`,
    String.raw`\banywhere\s+in\s+the\s+world\b`,
    String.raw`\bwork[- ]from[- ]anywhere\b(?!\s+in\s+(?!the\s+world\b))`,
    String.raw`\bhire\s+(?:from\s+)?(?:in\s+)?any\s+country\b`,
    String.raw`\bno\s+location\s+requirement\b`,
  ].join('|'),
  'i',
);

/**
 * Where applicants must be. Outranks {@link GLOBAL_CLAIM_RE}, because "Work From
 * Anywhere" is also a perk: when a posting says both, the restriction is real.
 */
const EXPLICIT_RESTRICTION_RE =
  /\b(?:accepting\s+applications?\s+(?:only\s+)?from|applications?\s+(?:are\s+)?(?:only\s+)?accepted\s+from|candidates?\s+must\s+(?:be\s+)?(?:located|based|reside)|must\s+(?:be\s+)?(?:located|based|reside)\s+in|open\s+to\s+candidates\s+(?:located\s+|based\s+)?in|we\s+(?:can\s+)?(?:only\s+)?hire\s+in|eligible\s+to\s+work\s+in|authori[sz]ed\s+to\s+work\s+in|residents?\s+of)\b/i;

/** An unqualified global claim with no explicit restriction elsewhere. */
export function hasGlobalHiringClaim(text: string): boolean {
  return GLOBAL_CLAIM_RE.test(text) && !EXPLICIT_RESTRICTION_RE.test(text);
}

/**
 * Wider than GLOBAL_CLAIM_RE, from the store's postings (2026-10-03). It only hands a place
 * field's exclusion to the model, so overmatching costs a model call, never a verdict.
 */
const BORDERLESS_CLAIM_RE = new RegExp(
  [
    String.raw`\b(?:remote(?:ly)?|work(?:ing)?\s+remotely)\s+from\s+anywhere\b(?!\s+in\s+(?!the\s+world\b))`,
    String.raw`\b(?:globally|fully|geographically|internationally)[- ]distributed\b`,
    String.raw`\bdistributed\s+(?:company|workforce|organi[sz]ation)\b`,
    String.raw`\basync[- ]first\b`,
    String.raw`\bteam\s+spans?\s+\d+\+?\s+countries\b`,
    String.raw`\b(?:remote|hire|hiring)\s+(?:talent\s+)?(?:world[- ]?wide|globally)\b`,
    String.raw`\bworld[- ]?wide\s+remote\b`,
    String.raw`\b(?:from|in)\s+any\s+country\b`,
    String.raw`\bany\s+time\s?zones?\b`,
    String.raw`\bregardless\s+of\s+(?:your\s+)?location\b`,
    String.raw`\blocation[- ](?:independent|agnostic)\b`,
    String.raw`\b(?:no\s+matter\s+where|wherever)\s+you\s+(?:live|are\s+based|are\s+located)\b`,
  ].join('|'),
  'i',
);

/**
 * The text says the job or its team has no borders ("work from anywhere", "globally distributed
 * team"). No restriction veto, unlike hasGlobalHiringClaim: the model reads the posting next.
 */
export function hasBorderlessClaim(text: string): boolean {
  return GLOBAL_CLAIM_RE.test(text) || BORDERLESS_CLAIM_RE.test(text);
}

export interface RegionMatch {
  /** Canonical region name, e.g. "EMEA". */
  name: string;
  /** ISO-3166-1 alpha-2 codes the region covers. */
  countries: Set<string>;
}

/**
 * The region a location string names, or null. Word-boundary matched, so
 * "Remote, Eastern Europe" resolves and "Georgia" (a country) doesn't.
 */
export function resolveRegion(text: string): RegionMatch | null {
  if (!text) return null;
  const lc = text.toLowerCase();
  for (const alias of ALIAS_KEYS) {
    // Escape the alias (some contain & and -) and require word boundaries.
    const pattern = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(^|[^a-z0-9])${pattern}([^a-z0-9]|$)`, 'i').test(lc)) continue;
    const name = ALIASES[alias];
    return { name, countries: new Set(REGIONS[name]) };
  }
  return null;
}

/** Every region name, for tests/tooling. */
export const REGION_NAMES = Object.keys(REGIONS);
