/**
 * Swaps the people, companies, images and session data in saved fixture pages for
 * mock ones: `pnpm scrub-fixtures [--check] [--names <file>] [files...]`.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export type NameKind = 'company' | 'person' | 'handle';
export interface KnownName {
  kind: NameKind;
  real: string;
  mock?: string;
}
export interface ScrubResult {
  text: string;
  changed: string[];
}
interface Swap {
  from: string;
  to: string;
}

export const MOCK_IMAGE = 'https://example.com/image.png';
const MOCK_UUID = '00000000-0000-0000-0000-000000000000';
const BENCH_FIXTURES = 'scripts/llm-bench/fixtures';

const FIRST_NAMES = [
  'Alice',
  'Bob',
  'Carol',
  'Dave',
  'Erin',
  'Frank',
  'Grace',
  'Heidi',
  'Ivan',
  'Judy',
  'Mallory',
  'Niaj',
  'Olivia',
  'Peggy',
  'Rupert',
  'Sybil',
  'Trent',
  'Victor',
  'Walter',
  'Wendy',
];
const LAST_NAMES = [
  'Doe',
  'Roe',
  'Bloggs',
  'Nerk',
  'Mustermann',
  'Kowalski',
  'Rossi',
  'Dupont',
  'Jansen',
  'Svensson',
  'Nordmann',
  'Petrov',
];
const COMPANY_WORDS = [
  'Amber',
  'Aspen',
  'Basalt',
  'Birch',
  'Cedar',
  'Cinder',
  'Cobalt',
  'Copper',
  'Coral',
  'Ember',
  'Flint',
  'Garnet',
  'Granite',
  'Hazel',
  'Indigo',
  'Ivory',
  'Jade',
  'Juniper',
  'Lichen',
  'Maple',
  'Onyx',
  'Opal',
  'Pine',
  'Quartz',
  'Russet',
  'Saffron',
  'Sage',
  'Slate',
  'Topaz',
  'Umber',
  'Willow',
  'Zinc',
];
const COMPANY_NOUNS = [
  'Anchor',
  'Atlas',
  'Badger',
  'Beacon',
  'Bison',
  'Bridge',
  'Canyon',
  'Comet',
  'Cove',
  'Dune',
  'Falcon',
  'Fjord',
  'Grove',
  'Harbor',
  'Heron',
  'Kestrel',
  'Lantern',
  'Marsh',
  'Meadow',
  'Orchard',
  'Otter',
  'Pebble',
  'Prairie',
  'Quarry',
  'Raven',
  'Ridge',
  'Summit',
  'Thistle',
  'Tundra',
  'Vista',
  'Walrus',
  'Zephyr',
];

const lowerSet = (words: readonly string[]) => new Set(words.map((w) => w.toLowerCase()));
const PERSON_WORDS = lowerSet([...FIRST_NAMES, ...LAST_NAMES]);
const FIRST_WORDS = lowerSet(FIRST_NAMES);
const LAST_WORDS = lowerSet(LAST_NAMES);
// Lowercase: a shouted employer's swap writes its mock shouted too ("FLINT ZEPHYR").
const COMPANY_FIRST = lowerSet(COMPANY_WORDS);
const COMPANY_SECOND = lowerSet(COMPANY_NOUNS);
// Also names the handlers read: a company called "Remote" would rewrite every work-type
// badge, and a board hiring for itself would rewrite the host its handler routes on.
const PROTECTED_NAMES = new Set([
  'remote',
  'hybrid',
  'onsite',
  'on-site',
  'linkedin',
  'indeed',
  'dice',
  'google',
  'glassdoor',
  'wellfound',
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'recruitee',
  'smartrecruiters',
  'workday',
  'jobvite',
  // cv-library's JSON-LD names every employer "confidential"; swapped, it rewrote the word in descriptions.
  'confidential',
]);

const FULL_NAME_KEYS = ['full_name', 'fullName', 'userName'];
const FIRST_NAME_KEYS = ['first_name', 'firstName'];
const LAST_NAME_KEYS = ['last_name', 'lastName'];
const HANDLE_KEYS = ['hnid', 'publicIdentifier'];
const COMPANY_KEYS = ['companyName', 'company_name'];
const ROLE_MAILBOXES = new Set([
  'careers',
  'jobs',
  'hr',
  'recruiting',
  'recruitment',
  'talent',
  'hiring',
  'apply',
  'support',
  'help',
  'info',
  'hello',
  'contact',
  'privacy',
  'legal',
  'security',
  'sales',
  'team',
  'press',
  'admin',
  'noreply',
  'no-reply',
]);

// One JSON quote as a page carries it: raw, backslash-escaped in a script string, or entity-encoded in an attribute.
const Q = String.raw`(?:"|\\"|&quot;)`;
const LEGAL_FORM =
  /(?:,?\s+(?:LLC|L\.L\.C\.|Inc\.?|Ltd\.?|Limited|GmbH|AG|SE|SA|S\.A\.|SAS|S\.L\.|S\.r\.l\.|B\.V\.|BV|N\.V\.|d\.o\.o\.|Oy|AB|ApS|AS|PLC|plc|Pty|Corp\.?|Corporation|KG|& Co\.|sp\. z o\.\s?o\.))+$/;
// One level of parentheses stays inside a URL ("engineer-(react)-at-acme"); an unmatched one ends it.
const URL_TOKEN =
  /(?:(?:https?:)?(?:\\?\/){2}|\bwww\.)(?:(?!&quot;|&#39;)[^\s"'<>()\\]|\\[/u]|\((?:(?!&quot;|&#39;)[^\s"'<>()\\])*\))+/g;
const RELATIVE_URL_ATTR = /(\s(?:href|src|action)=)(?:"(\/[^"]*)"|(\/[^\s>"']*))/g;
const EMAIL = /(?<!\\)[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+([A-Za-z]{2,}))(?![A-Za-z0-9])/g;
const NOT_A_MAIL_DOMAIN = /^(png|jpe?g|gif|svg|webp|avif|ico|css|js)$/i;
const RESERVED_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const PHOTO_OR_SIGNED_URL =
  /X-Amz-(?:Credential|Security-Token|Signature)|profile-(?:displayphoto|framedphoto)|\/avatars\//;
const IMAGE_FIELD = new RegExp(
  String.raw`(${Q})([A-Za-z_$]*(?:avatar|logo|photo|picture|image|icon|thumb)[A-Za-z_$]*)\1(\s*:\s*)\1((?:https?:)?\\?\/[^"'\s<>]*?)\1`,
  'gi',
);
// A slug or path held as data, under a link-ish key or as any value that starts with a slash.
const LINK_FIELD = new RegExp(
  String.raw`(${Q})([A-Za-z_]*(?:[Ss]lug|[Uu]rl|URL|[Hh]ref|[Pp]ath|[Ll]ink)[A-Za-z_]*)\1(\s*:\s*)\1((?:(?!\1)[^"'\s<>\\])*)\1`,
  'g',
);
const RELATIVE_PATH_VALUE = new RegExp(
  String.raw`(${Q})(\/[^/\s"'<>\\](?:(?!\1)[^"'\s<>\\])*)\1`,
  'g',
);
const IMAGE_PATH_VALUE = new RegExp(
  String.raw`(${Q})(?:(?!\1)[^\s"'<>\\])+?\.(?:png|jpe?g|gif|webp|svg|avif)(?:\?(?:(?!\1)[^\s"'<>\\])*)?\1`,
  'gi',
);
const CURRENT_USER_ID = new RegExp(
  String.raw`currentUser${Q}\s*:\s*\{\s*${Q}id${Q}\s*:\s*(\d{3,})`,
  'g',
);
const ACCOUNT_ID_FIELD = new RegExp(
  String.raw`(${Q}|')?(candidateId|recruiterId)\1?(\s*[:=]\s*)(${Q}|')([A-Za-z0-9_.=+/-]{16,})\4`,
  'g',
);
// Credentials: a JWT or a Google key by its own shape, anything else by the name of its field.
const JWT = /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}(?:\.[\w-]*)?/g;
const GOOGLE_KEY = /\bAIza[\w-]{35}/g;
const SECRET_FIELD = new RegExp(
  String.raw`(?<![\w-])[\w-]*(?:token|secret|api[_-]?key|password|csrf|jwt|session[_-]?id)(?:${Q}|')?\s*[:=]\s*(${Q}|')([\w.=+/-]{16,})\1`,
  'gi',
);
const PHONE_FIELD = new RegExp(
  String.raw`(\btel:|${Q}[a-z_]*(?:phone|mobile)[a-z_]*${Q}\s*:\s*${Q})(\+?[\d ()./-]{7,})`,
  'gi',
);
// A signed-in page states its reader as a record under one of these keys. Phone, salary and work
// history have no shape to search for, so a record holding a personal key is blanked whole.
const ACCOUNT_RECORD = new RegExp(
  String.raw`(${Q})(?:profile|(?:user|developer|candidate)_?profile|current_?user|target_?user|user|candidate)\1\s*:\s*(?=\{)`,
  'gi',
);
const PERSONAL_KEY = new RegExp(
  String.raw`${Q}(?:e-?mail|phone\w*|first_?name|last_?name|full_?name|salary\w*)${Q}\s*:`,
  'i',
);
// A whole JSON string per way a page writes its quotes, so a brace or quote inside one is not read as structure.
const STRING_BY_QUOTE: Readonly<Record<string, string>> = {
  '"': String.raw`"(?:[^"\\]|\\[^])*"`,
  '&quot;': String.raw`&quot;(?:\\(?:&quot;|[^])|(?!&quot;)[^\\])*&quot;`,
  '\\"': String.raw`\\"(?:\\\\(?:\\["\\]|[^\\])|(?!\\")[^])*?\\"`,
};
// A link is a posting when a path segment ("/jobs/", "<title>-at-<company>") or its host says so,
// or a job-id parameter names it.
const JOB_SEGMENT =
  /^(?:jobs?|job-detail|viewjob|view|[jop]|remote-jobs|react-jobs|positions?|postings?|jobposting|detail-offre|rpd|nabidka|emplois|vacanc(?:y|ies)|openings?)$/i;
const JOB_HOST = /^(?:jobs|careers|apply|job-boards|boards)\./i;
const JOB_ID_PARAM = /[?&](?:amp;)?(?:jk|vjk|jobId|currentJobId|gh_jid)=([A-Za-z0-9-]{4,})/g;
// Ids only one kind of link carries; anywhere else the same name means something else.
const SCOPED_LINK_IDS: ReadonlyArray<[(url: URL) => boolean, RegExp]> = [
  // hr-manager's apply link names the employer (cid) and its department beside the posting.
  [
    (url) => /(?:^|\.)hr-manager\.net$/i.test(url.hostname),
    /[?&](?:amp;)?(?:cid|ProjectId|DepartmentId)=(\d{4,})/g,
  ],
  // Jobindex's click wrapper, relative on its own pages, names a related posting by its tid alone.
  [(url) => url.pathname === '/c', /[?&](?:amp;)?t=([a-z]\d{5,})(?![A-Za-z0-9])/g],
  // pracuj's employer page, which a multi-location card links instead of a posting.
  [
    (url) => url.hostname === 'pracodawcy.pracuj.pl',
    /\/company\/(\d{4,})|[?&](?:amp;)?pid=(\d{4,})/g,
  ],
];
// Posting paths whose id sits beside title words, captured alone: split into tokens, the slug
// would lend its own words ("DevOps") to the ids.
const POSTING_PATH_IDS: readonly RegExp[] = [
  /^\/jobannonce\/([a-z]\d+)(?:\/|$)/, // jobindex
  /,oferta,([^/,]+)$/, // pracuj, theprotocol
  /\/(?:of|em)-(i[0-9a-f]+)(?:\/|$)/, // infojobs posting and employer
  /\/rf-([0-9a-f]+)$/, // tecnoempleo
  /^\/(?:en\/job-offer|fr\/offre-d-emploi)\/[^/]+\/[^/]+\/(\d+)$/, // jobillico
  /^\/offres\/recherche\/detail\/([0-9A-Z]+)\/?$/, // francetravail
  /^\/tyopaikat\/tyo\/[^/]+-(\d+)(?:\/|$)/, // duunitori
  /^\/[a-z-]+--[^/]+--(\d+)-inline\.html$/i, // stepstone
];
// Posting paths whose slug is the whole id: any other slug does not serve the posting.
const POSTING_PATH_SLUGS: readonly RegExp[] = [
  /^\/fr\/tech-it\/job-mission\/[^/]+\/([^/]+)$/, // free-work
  /^\/job-offer\/([a-z0-9-]+)\/?$/, // justjoin
];
const ASSET_PATH = /\.(?:pdf|js|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|json|xml|txt|mp4|webm)$/i;
const JOB_ID_CARRIER = new RegExp(
  String.raw`data-(?:occludable-)?job-id=["']([A-Za-z0-9-]{4,})|data-test-offerid=["'](\d{4,})|data-jk=["']([A-Za-z0-9]{4,})|(?:job|posting)[\w-]*?[-_:](\d{6,})(?!\d)|${Q}(?:jobId|jobPostingId|job_id)${Q}\s*:\s*(?:${Q})?([A-Za-z0-9-]{4,})|${Q}numeroOffre${Q}\s*:\s*${Q}Offre n° ([0-9A-Z]+)`,
  'gi',
);
const UUID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_IN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const DIGITS = '0123456789';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';

const pick = (list: readonly string[], key: string, salt: string): string =>
  list[
    createHash('sha256').update(`${salt}:${key.toLowerCase()}`).digest().readUInt32BE(0) %
      list.length
  ];

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function getMockPersonToken(token: string, position: 'first' | 'last'): string {
  const mock =
    position === 'first' ? pick(FIRST_NAMES, token, 'first') : pick(LAST_NAMES, token, 'last');
  return token === token.toLowerCase() ? mock.toLowerCase() : mock;
}

function getMockPerson(name: string): string {
  const tokens = name.split(/\s+/);
  const first = getMockPersonToken(tokens[0], 'first');
  if (tokens.length === 1) return first;
  return `${first} ${getMockPersonToken(tokens[tokens.length - 1], 'last')}`;
}

const getMockCompany = (core: string) =>
  `${pick(COMPANY_WORDS, core, 'company')} ${pick(COMPANY_NOUNS, core, 'company-noun')}`;

const getMockHandle = (handle: string) =>
  `${pick(FIRST_NAMES, handle, 'handle')}-${pick(LAST_NAMES, handle, 'handle-last')}`.toLowerCase();

const isMockPerson = (name: string) =>
  name.split(/\s+/).every((token) => PERSON_WORDS.has(token.toLowerCase()));

function isMockCompany(core: string): boolean {
  const [first, second, ...rest] = core.toLowerCase().split(' ');
  return rest.length === 0 && COMPANY_FIRST.has(first) && COMPANY_SECOND.has(second ?? '');
}

function isMockHandle(handle: string): boolean {
  const [first, last, ...rest] = handle.toLowerCase().split('-');
  return rest.length === 0 && FIRST_WORDS.has(first) && LAST_WORDS.has(last ?? '');
}

const isPersonName = (value: string) =>
  /^\p{L}[\p{L}'’.-]*(?:\s+\p{L}[\p{L}'’.-]*){0,3}$/u.test(value);

// Workday prefixes an entity code and every board keeps the legal form; neither identifies anyone.
const getCompanyCore = (name: string) =>
  name
    .replace(/^\d+\s+/, '')
    .replace(LEGAL_FORM, '')
    .trim();

function decodeValue(raw: string): string {
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\\\//g, '/');
}

// Each way a page may write the same name; a mock is written the same way as what it replaces.
const ENCODINGS: Array<(s: string) => string> = [
  (s) => s,
  (s) => s.replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;'),
  (s) => s.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;'),
  (s) => s.replace(/[&'\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
];

function* findFieldValues(text: string, keys: readonly string[]): Generator<string> {
  const field = new RegExp(
    String.raw`(${Q})(?:${keys.join('|')})\1\s*:\s*\1((?:(?!\1)[^<>\n]){1,120}?)\1`,
    'g',
  );
  for (const match of text.matchAll(field)) yield decodeValue(match[2]).trim();
}

function collectHiringOrganizations(node: unknown, names: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item) => collectHiringOrganizations(item, names));
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'hiringOrganization') collectHiringOrganizations(value, names);
    else if (typeof value === 'string') names.push(value);
    else if (value && typeof value === 'object' && 'name' in value) names.push(String(value.name));
  }
}

function findJsonLdCompanies(text: string): string[] {
  const names: string[] = [];
  for (const [, body] of text.matchAll(
    /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      // The same tolerance as readJobPostingsLd: characters below a space (raw tabs) break JSON.parse.
      collectHiringOrganizations(JSON.parse(body.replace(/[^ -\uffff]+/g, ' ')), names);
    } catch {
      // A page's malformed JSON-LD is kept as the page served it.
    }
  }
  return names.map(decodeValue);
}

// A first name alone is too common a word to replace page-wide; name fields swap it in place.
const isFullPersonName = (value: string) => value.includes(' ') && isPersonName(value);

// Only member profiles: a social link elsewhere is as often the board's own account as a person's.
function findLinkedPeople(text: string): KnownName[] {
  const slugs = [...text.matchAll(/linkedin\.com(?:\\?\/)in(?:\\?\/)([A-Za-z0-9%_-]{3,100})/g)];
  const anchors = [...text.matchAll(/<a\b[^>]*linkedin\.com\/in\/[^>]*>\s*([^<]{2,80}?)\s*<\/a>/g)];
  return [
    ...slugs.map(([, handle]): KnownName => ({ kind: 'handle', real: handle })),
    ...anchors
      .map(([, name]) => decodeValue(name))
      .filter(isFullPersonName)
      .map((real): KnownName => ({ kind: 'person', real })),
  ];
}

/** What the page itself says is a person, handle or company. */
export function findNames(text: string): KnownName[] {
  const companies = [...findJsonLdCompanies(text), ...findFieldValues(text, COMPANY_KEYS)];
  const people = [...findFieldValues(text, FULL_NAME_KEYS)].filter(isFullPersonName);
  return [
    ...companies.map((real): KnownName => ({ kind: 'company', real })),
    ...people.map((real): KnownName => ({ kind: 'person', real })),
    ...[...findFieldValues(text, HANDLE_KEYS)].map((real): KnownName => ({ kind: 'handle', real })),
    ...findLinkedPeople(text),
  ];
}

function normalizeName(name: KnownName): KnownName {
  if (name.kind !== 'company') return { ...name, real: name.real.trim() };
  return { ...name, real: getCompanyCore(name.real), mock: name.mock && getCompanyCore(name.mock) };
}

function isReplaceable({ kind, real }: KnownName): boolean {
  if (real.length < 2 || PROTECTED_NAMES.has(real.toLowerCase())) return false;
  // A company called "222" would rewrite every #222 colour in the page's CSS.
  if (kind === 'company') return /\p{L}/u.test(real) && !isMockCompany(real);
  if (kind === 'handle') return !isMockHandle(real);
  return !isMockPerson(real);
}

const MOCK_BY_KIND: Record<NameKind, (real: string) => string> = {
  company: getMockCompany,
  person: getMockPerson,
  handle: getMockHandle,
};

const getSlugWords = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

function getCompanySwaps(real: string, mock: string): { text: Swap[]; slugs: Swap[] } {
  const text = ENCODINGS.map((encode) => ({ from: encode(real), to: encode(mock) }));
  if (real.includes(' '))
    text.push({ from: real.replace(/\s+/g, ''), to: mock.replace(/\s+/g, '') });
  // Headings shout the name ("ABOUT ACME"); too short a name would match unrelated acronyms.
  const isShoutable = /\p{L}{4}/u.test(real) && real.toUpperCase() !== real;
  if (isShoutable) text.push({ from: real.toUpperCase(), to: mock.toUpperCase() });
  // A one-word name slugs the same three ways; the hyphen form is the one valid in a hostname.
  const slugs = ['-', '', '_']
    .map((sep) => ({ from: getSlugWords(real).join(sep), to: getSlugWords(mock).join(sep) }))
    .filter(
      (swap, i, all) => swap.from.length >= 3 && all.findIndex((s) => s.from === swap.from) === i,
    );
  return { text, slugs };
}

function buildSwaps(names: KnownName[]): { text: Swap[]; handles: Swap[]; slugs: Swap[] } {
  const unique = new Map<string, KnownName>();
  for (const name of names.map(normalizeName).filter(isReplaceable)) {
    if (!unique.has(`${name.kind}:${name.real}`)) unique.set(`${name.kind}:${name.real}`, name);
  }
  const swaps = { text: [] as Swap[], handles: [] as Swap[], slugs: [] as Swap[] };
  for (const { kind, real, mock = MOCK_BY_KIND[kind](real) } of unique.values()) {
    if (kind === 'handle') swaps.handles.push({ from: real, to: mock });
    if (kind === 'person')
      swaps.text.push(...ENCODINGS.map((encode) => ({ from: encode(real), to: encode(mock) })));
    if (kind !== 'company') continue;
    const company = getCompanySwaps(real, mock);
    swaps.text.push(...company.text);
    swaps.slugs.push(...company.slugs);
  }
  return swaps;
}

function replaceBounded(text: string, swaps: Swap[], boundary: string, flags: string): string {
  const isCaseless = flags.includes('i');
  const table = new Map(
    swaps.map((s): [string, string] => [isCaseless ? s.from.toLowerCase() : s.from, s.to]),
  );
  if (table.size === 0) return text;
  const alternation = [...table.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  // The last character of an escape (a backslash-n, a backslash-u code, a %2f) is a word break.
  const escapeTail = String.raw`\\|\\u[0-9a-fA-F]{0,3}|%[0-9a-fA-F]`;
  const pattern = new RegExp(
    `(?<!(?<!${escapeTail})${boundary})(?:${alternation})(?!${boundary})`,
    `g${flags}`,
  );
  return text.replace(
    pattern,
    (match) => table.get(isCaseless ? match.toLowerCase() : match) ?? match,
  );
}

function replaceInLinks(text: string, replace: (link: string) => string): string {
  const replaceField = (_: string, quote: string, key: string, colon: string, value: string) =>
    `${quote}${key}${quote}${colon}${quote}${replace(value)}${quote}`;
  return text
    .replace(URL_TOKEN, replace)
    .replace(RELATIVE_URL_ATTR, (_, attr: string, quoted?: string, bare?: string) =>
      quoted === undefined ? `${attr}${replace(bare ?? '')}` : `${attr}"${replace(quoted)}"`,
    )
    .replace(LINK_FIELD, replaceField)
    .replace(
      RELATIVE_PATH_VALUE,
      (_, quote: string, value: string) => `${quote}${replace(value)}${quote}`,
    );
}

export function replaceNames(text: string, names: KnownName[]): string {
  const swaps = buildSwaps(names);
  // Links first: a lowercase brand ("acmeglue") would otherwise take the spaced mock into a path.
  const withLinks = replaceInLinks(text, (url) =>
    replaceBounded(url, swaps.slugs, '[a-z0-9]', 'i'),
  );
  const withNames = replaceBounded(withLinks, swaps.text, String.raw`[\p{L}\p{N}_]`, 'u');
  return replaceBounded(withNames, swaps.handles, String.raw`[\p{L}\p{N}_-]`, 'iu');
}

function replaceEmails(text: string): string {
  return text.replace(EMAIL, (email, domain: string, tld: string) => {
    if (NOT_A_MAIL_DOMAIN.test(tld) || RESERVED_DOMAIN.test(domain)) return email;
    const mailbox = email.slice(0, email.indexOf('@'));
    const local = ROLE_MAILBOXES.has(mailbox.toLowerCase())
      ? mailbox
      : getMockHandle(email).replace('-', '.');
    return `${local}@example.com`;
  });
}

function replaceField(
  text: string,
  keys: readonly string[],
  getMock: (value: string) => string,
): string {
  const field = new RegExp(
    String.raw`(${Q})(${keys.join('|')})\1(\s*:\s*)\1((?:(?!\1)[^<>\n]){1,80}?)\1`,
    'g',
  );
  return text.replace(field, (match, quote: string, key: string, colon: string, raw: string) => {
    const value = decodeValue(raw)
      .replace(/[,.;:]+$/, '')
      .trim();
    if (!isPersonName(value) || isMockPerson(value) || isMockCompany(value)) return match;
    return `${quote}${key}${quote}${colon}${quote}${getMock(value)}${quote}`;
  });
}

function replaceNameFields(text: string): string {
  const withFull = replaceField(text, FULL_NAME_KEYS, getMockPerson);
  const withFirst = replaceField(withFull, FIRST_NAME_KEYS, (value) =>
    getMockPersonToken(value, 'first'),
  );
  return replaceField(withFirst, LAST_NAME_KEYS, (value) => getMockPersonToken(value, 'last'));
}

const setAttribute = (tag: string, attributes: string, value: string) =>
  tag.replace(
    new RegExp(`(\\s(?:${attributes})=)(?:(["'])(?!data:)[^"']*\\2|(?!["']|data:)[^\\s>]+)`, 'gi'),
    (_, attr: string, quote = '') => `${attr}${quote}${value}${quote}`,
  );

function replaceImages(text: string): string {
  return text
    .replace(/<(?:img|source)\b[^>]*>/gi, (tag) =>
      setAttribute(tag, 'src|srcset|data-src|data-srcset', MOCK_IMAGE),
    )
    .replace(/<meta\b[^>]*(?:og|twitter):image[^>]*>/gi, (tag) =>
      setAttribute(tag, 'content', MOCK_IMAGE),
    )
    .replace(
      /(\sstyle=)(["'])((?:(?!\2).)*)\2/gi,
      (_, attr: string, quote: string, style: string) =>
        `${attr}${quote}${style.replace(/url\(([^)]*)\)/gi, (url, inner: string) => (/https?:|\/\//.test(inner) ? `url(${MOCK_IMAGE})` : url))}${quote}`,
    )
    .replace(IMAGE_FIELD, `$1$2$1$3$1${MOCK_IMAGE}$1`)
    .replace(IMAGE_PATH_VALUE, `$1${MOCK_IMAGE}$1`)
    .replace(URL_TOKEN, (url) => (PHOTO_OR_SIGNED_URL.test(url) ? MOCK_IMAGE : url));
}

function isJobIdToken(token: string): boolean {
  // Placeholders a test wrote by hand ("99999") are no one's posting.
  if (new Set(token.toLowerCase().replace(/-/g, '')).size === 1) return false;
  if (UUID_ID.test(token)) return true;
  if (/^\d+$/.test(token)) return token.length >= 4 && !/^(?:19|20)\d\d$/.test(token);
  if (/^[A-Za-z0-9]{5,}$/.test(token) && /\d/.test(token) && /[A-Za-z]/.test(token)) return true;
  // Letters only: a random id mixes case inside ("xQzkPwe"), a word capitalises its first letter.
  return /^[A-Za-z]{6,8}$/.test(token) && /[a-z]/.test(token) && /[A-Z]/.test(token.slice(1));
}

function parseLink(link: string): URL | null {
  try {
    return new URL(link.replace(/\\\//g, '/').replace(/^\/\//, 'https://'), 'https://x.invalid');
  } catch {
    return null;
  }
}

// The parser re-encodes what the page wrote ("{{ job.title }}" becomes "%7B%7B%20job..."), and split
// on its punctuation that would yield tokens the page never held.
function decodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

// net-empregos links a posting as /<id>/<slug>/ with no jobs segment; an app link's
// /<id>/<token> (onelink.me) is two ids, not an id and a title.
const isNumberedSlugPath = (segments: string[]): boolean =>
  segments.length === 2 &&
  /^\d{6,}$/.test(segments[0]!) &&
  /[a-z]{3}/i.test(segments[1]!) &&
  !isJobIdToken(segments[1]!);

const findPathMatches = (pathname: string, rules: readonly RegExp[]): string[] =>
  rules.flatMap((rule) => rule.exec(pathname)?.[1] ?? []);

// A share button carries the posting's own link, percent-encoded, as a query value. Only the
// shapes above are read there: the general rules would also take ATS links from LinkedIn fixtures.
const findSharedPostingIds = (url: URL): string[] =>
  [...url.searchParams.values()].flatMap((value) => {
    const shared = /^https?:\/\//.test(value) ? parseLink(value) : null;
    return shared ? findPathMatches(decodePath(shared.pathname), POSTING_PATH_IDS) : [];
  });

function findLinkJobIds(link: string, isPosting = false): string[] {
  const url = parseLink(link);
  const scoped = SCOPED_LINK_IDS.flatMap(([isScope, ids]) => (url && isScope(url) ? [ids] : []));
  const params = [JOB_ID_PARAM, ...scoped].flatMap((ids) =>
    [...link.matchAll(ids)].flatMap((match) => match.slice(1).filter(Boolean)),
  );
  if (!url || ASSET_PATH.test(url.pathname)) return params.filter(isJobIdToken);
  const pathname = decodePath(url.pathname);
  const pathIds = findPathMatches(pathname, POSTING_PATH_IDS);
  const segments = pathname.split('/').filter(Boolean);
  const isJobLink =
    isPosting ||
    params.length > 0 ||
    JOB_HOST.test(url.hostname) ||
    segments.some((segment) => JOB_SEGMENT.test(segment) || /-at-/.test(segment)) ||
    isNumberedSlugPath(segments);
  // A UUID is lifted out whole first: split on its dashes, its pieces would each read as an id.
  const tokens = isJobLink
    ? segments.flatMap((segment) => [
        ...(segment.match(UUID_IN) ?? []),
        ...segment.replace(UUID_IN, ' ').split(/[^A-Za-z0-9]+/),
      ])
    : [];
  return [...params, ...pathIds, ...tokens, ...findSharedPostingIds(url)].filter(isJobIdToken);
}

// The page's own address, which names its posting whatever the path looks like.
function findOwnLinks(text: string): string[] {
  const source = [...text.matchAll(/<!-- source: (\S+) -->/g)].map(([, url]) => url);
  const tags = [
    ...text.matchAll(/<(?:link|meta)\b[^>]*(?:rel="canonical"|property="og:url")[^>]*>/g),
  ];
  const urls = tags.map(([tag]) => /\s(?:href|content)="([^"]+)"/.exec(tag)?.[1] ?? '');
  return [...source, ...urls].filter(Boolean);
}

/** Job ids the page carries that no run has randomised yet. */
export function findJobIds(text: string): Set<string> {
  const ids: string[] = [];
  replaceInLinks(text, (link) => {
    ids.push(...findLinkJobIds(link));
    return link;
  });
  for (const link of findOwnLinks(text)) ids.push(...findLinkJobIds(link, true));
  for (const match of text.matchAll(JOB_ID_CARRIER)) ids.push(...match.slice(1).filter(Boolean));
  return new Set(ids.filter((id) => isJobIdToken(id) && !isRandomizedJobId(id)));
}

// Hex stays hex and a mixed id's first letter comes from g-z, so a randomised id reads back with the
// same alphabets as its original; that is what lets the check below recognise it.
function getIdAlphabets(id: string): Array<string | null> {
  if (UUID_ID.test(id)) {
    return [...id].map((c, i) => (c === '-' || i === 14 || i === 19 ? null : `${DIGITS}abcdef`));
  }
  const isHexId = /^[0-9a-f]*[a-f][0-9a-f]*$/.test(id) || /^[0-9A-F]*[A-F][0-9A-F]*$/.test(id);
  const firstLetter = [...id].findIndex((c) => /[A-Za-z]/.test(c));
  const getLetters = (i: number) => {
    if (isHexId) return 'abcdef';
    return i === firstLetter ? LOWER.slice(6) : LOWER;
  };
  return [...id].map((c, i) => {
    if (/\d/.test(c)) return i === 0 && /^\d+$/.test(id) ? DIGITS.slice(1) : DIGITS;
    if (!/[A-Za-z]/.test(c)) return null;
    return c === c.toUpperCase() ? getLetters(i).toUpperCase() : getLetters(i);
  });
}

function* getHashBytes(seed: string): Generator<number> {
  for (let block = 0; block < 64; block++)
    yield* createHash('sha256').update(`${seed}:${block}`).digest();
}

function fillFromHash(
  chars: string[],
  positions: number[],
  alphabets: Array<string | null>,
  seed: string,
): string[] {
  const bytes = getHashBytes(seed);
  const filled = [...chars];
  for (const i of positions) filled[i] = alphabets[i]![bytes.next().value! % alphabets[i]!.length];
  return filled;
}

const CHECK_LENGTH = 3;
// Eight digits or hex characters leave five random ones in front of the check, so short ids grow.
const MIN_PLAIN_ID_LENGTH = 8;
const isPlainId = (id: string) => /^\d+$/.test(id) || /^[0-9a-f]+$/i.test(id);

const getVariablePositions = (alphabets: Array<string | null>) =>
  alphabets.flatMap((alphabet, i) => (alphabet ? [i] : []));

// The last characters are a check over the rest: a second run knows its own output from a real id.
function signJobId(chars: string[]): string {
  const alphabets = getIdAlphabets(chars.join(''));
  const checks = getVariablePositions(alphabets).slice(-CHECK_LENGTH);
  const payload = chars.map((c, i) => (checks.includes(i) ? '*' : c)).join('');
  return fillFromHash(chars, checks, alphabets, `job-id-check:${payload}`).join('');
}

// A UUID is the same id in either case, so both are keyed and checked lowercase.
const toJobIdKey = (id: string) => (UUID_ID.test(id) ? id.toLowerCase() : id);

// StepStone boards end a slug "<company>-job108228842", InfoJobs a path "of-i<hex>"; the word stays
// for the handler. Twenty characters keep a short randomised "i" + digits id from reading as one.
const WORD_PREFIXED_ID = /^(job)(\d{4,})$|^(i)([0-9a-f]{20,})$/i;
const splitPrefixedId = (id: string): [string, string] | null => {
  const match = WORD_PREFIXED_ID.exec(id);
  return match ? [match[1] ?? match[3]!, match[2] ?? match[4]!] : null;
};

function isRandomizedJobId(id: string): boolean {
  const prefixed = splitPrefixedId(id);
  if (prefixed) return isRandomizedJobId(prefixed[1]);
  const key = toJobIdKey(id);
  if (isPlainId(key) && key.length < MIN_PLAIN_ID_LENGTH) return false;
  return signJobId([...key]) === key;
}

function fillSignedId(template: string, seed: string): string {
  const alphabets = getIdAlphabets(template);
  const payload = getVariablePositions(alphabets).slice(0, -CHECK_LENGTH);
  return signJobId(fillFromHash([...template], payload, alphabets, seed));
}

function randomizeJobId(id: string): string {
  const prefixed = splitPrefixedId(id);
  if (prefixed) return prefixed[0] + randomizeJobId(prefixed[1]);
  const key = toJobIdKey(id);
  const template = isPlainId(key) ? key.padEnd(MIN_PLAIN_ID_LENGTH, '0') : key;
  const signed = fillSignedId(template, `job-id:${key}`);
  return id === key ? signed : signed.toUpperCase();
}

function getJobIdSwaps(id: string): Swap[] {
  const to = randomizeJobId(id);
  // A list card also writes the id bare ("job-title-<hex>"), where the prefixed swap cannot reach.
  const bare = splitPrefixedId(id)?.[1];
  if (bare)
    return [
      { from: id, to },
      { from: bare, to: randomizeJobId(bare) },
    ];
  if (!UUID_ID.test(id)) return [{ from: id, to }];
  const key = toJobIdKey(to);
  return [
    { from: id.toLowerCase(), to: key },
    { from: id.toUpperCase(), to: key.toUpperCase() },
  ];
}

export function replaceJobIds(text: string, ids: Iterable<string>): string {
  const swaps = [...ids].flatMap(getJobIdSwaps);
  const isUuid = (swap: Swap) => UUID_ID.test(swap.from);
  // A four-digit id may also be a year or a count in the prose around it, so only links change.
  const isShort = (swap: Swap) => swap.from.length < 5;
  // A UUID has a fixed length, so text glued after it ("…d691Apply") is no reason to skip it.
  const withUuids = replaceBounded(text, swaps.filter(isUuid), '[^\\s\\S]', '');
  const long = swaps.filter((swap) => !isUuid(swap) && !isShort(swap));
  const withLong = replaceBounded(withUuids, long, '[A-Za-z0-9]', '');
  const short = swaps.filter(isShort);
  return replaceInLinks(withLong, (link) => replaceBounded(link, short, '[A-Za-z0-9]', ''));
}

// A signed number makes the mock read as scrubbed on a second run, as a randomised id does.
const MOCK_SLUG = /^posting-(\d{8})$/;
function isMockSlug(slug: string): boolean {
  const digits = MOCK_SLUG.exec(slug)?.[1];
  return digits !== undefined && isRandomizedJobId(digits);
}
const getMockSlug = (slug: string) => `posting-${fillSignedId('10000000', `job-slug:${slug}`)}`;

function findPostingSlugs(text: string): Set<string> {
  const slugs: string[] = [];
  const collect = (link: string) => {
    const url = parseLink(link);
    if (url) slugs.push(...findPathMatches(decodePath(url.pathname), POSTING_PATH_SLUGS));
    return link;
  };
  replaceInLinks(text, collect);
  findOwnLinks(text).forEach(collect);
  return new Set(slugs.filter((slug) => !isMockSlug(slug)));
}

// Before the ids: a slug's own trailing id ("…-javascript-d46eaa7a") would otherwise change first.
function replacePostingSlugs(text: string): string {
  const swaps = [...findPostingSlugs(text)].map((from) => ({ from, to: getMockSlug(from) }));
  return replaceBounded(text, swaps, '[A-Za-z0-9_-]', '');
}

function replaceSessionData(text: string): string {
  const ids = new Map(
    [...text.matchAll(CURRENT_USER_ID)].map(([, id]): [string, string] => [id, '0']),
  );
  const withoutFields = text
    .replace(/<meta\b[^>]*csrf-token[^>]*>/gi, (tag) =>
      tag.replace(/(\scontent=)(["'])[^"']*\2/i, '$1$2$2'),
    )
    .replace(
      /<input\b[^>]*name=["'](?:csrfmiddlewaretoken|authenticity_token|_csrf|csrf_token)["'][^>]*>/gi,
      (tag) => tag.replace(/(\svalue=)(["'])[^"']*\2/i, '$1$2$2'),
    )
    .replace(
      ACCOUNT_ID_FIELD,
      (_, keyQuote = '', key: string, colon: string, quote: string, value: string) => {
        if (value !== MOCK_UUID) ids.set(value, MOCK_UUID);
        return `${keyQuote}${key}${keyQuote}${colon}${quote}${MOCK_UUID}${quote}`;
      },
    );
  // The same id also rides in links and sibling fields, such as a recruiter's profile URL.
  return [...ids].reduce(
    (current, [id, mock]) =>
      current.replace(new RegExp(`(?<![\\w-])${escapeRegExp(id)}(?![\\w-])`, 'g'), mock),
    withoutFields,
  );
}

const mask = (value: string) => value.replace(/[A-Za-z0-9]/g, '0');

/** Masks at the same length: a streamed React payload states the length of each chunk it carries. */
function replaceSecrets(text: string): string {
  const inFields = [...text.matchAll(SECRET_FIELD)]
    .map(([, , value]) => value)
    .filter((value) => /\d/.test(value) && /[A-Za-z]/.test(value));
  const byShape = [JWT, GOOGLE_KEY].flatMap((shape) => [...text.matchAll(shape)].map(([v]) => v));
  return [...new Set([...byShape, ...inFields])]
    .sort((a, b) => b.length - a.length)
    .reduce((current, secret) => current.replaceAll(secret, mask(secret)), text);
}

const replacePhones = (text: string): string =>
  text.replace(PHONE_FIELD, (_, lead: string, phone: string) => lead + mask(phone));

function findRecordEnd(text: string, start: number, quote: string): number {
  const token = new RegExp(`${STRING_BY_QUOTE[quote]}|[{}]`, 'g');
  token.lastIndex = start;
  let depth = 0;
  for (let match = token.exec(text); match; match = token.exec(text)) {
    if (match[0] === '{') depth += 1;
    if (match[0] === '}') depth -= 1;
    if (depth === 0) return token.lastIndex;
  }
  return start;
}

/** Empties the strings and zeroes the numbers, so the parsers still meet every key. */
const blankRecord = (record: string, quote: string): string =>
  record.replace(
    new RegExp(String.raw`(${STRING_BY_QUOTE[quote]})(\s*:)?|-?\d+(?:\.\d+)?`, 'g'),
    (whole, string?: string, colon?: string) => {
      if (string === undefined) return '0';
      return colon === undefined ? quote + quote : whole;
    },
  );

function blankAccountRecords(text: string): string {
  let out = '';
  let from = 0;
  for (const match of text.matchAll(ACCOUNT_RECORD)) {
    const start = match.index + match[0].length;
    if (start < from) continue;
    const end = findRecordEnd(text, start, match[1]);
    const record = text.slice(start, end);
    if (!PERSONAL_KEY.test(record)) continue;
    out += text.slice(from, start) + blankRecord(record, match[1]);
    from = end;
  }
  return out + text.slice(from);
}

export function scrubFixture(text: string, known: KnownName[] = []): ScrubResult {
  // Names come off the page as it was captured; the names file goes first so its mocks win.
  const names = [...known, ...findNames(text)];
  const steps: Array<[string, (current: string) => string]> = [
    ['emails', replaceEmails],
    ['names', (current) => replaceNames(current, names)],
    ['name fields', replaceNameFields],
    ['images', replaceImages],
    ['posting slugs', replacePostingSlugs],
    ['job ids', (current) => replaceJobIds(current, findJobIds(current))],
    ['session data', replaceSessionData],
    ['secrets', replaceSecrets],
    ['phone numbers', replacePhones],
    // Last: the steps above read the account's name and id off these records to replace them page-wide.
    ['account records', blankAccountRecords],
  ];
  const changed: string[] = [];
  let current = text;
  for (const [label, step] of steps) {
    const next = step(current);
    if (next !== current) changed.push(label);
    current = next;
  }
  return { text: current, changed };
}

const NAME_LINE = /^(company|person|handle)\s+(.+?)(?:\s+=>\s+(.+))?$/;

export function parseNamesFile(text: string): KnownName[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const match = NAME_LINE.exec(line);
      if (!match)
        throw new Error(
          `names file: cannot read "${line}" (want "<company|person|handle> <real> [=> <mock>]")`,
        );
      return { kind: match[1] as NameKind, real: match[2], mock: match[3] };
    });
}

export function listFixtures(root: string): string[] {
  const inDir = (dir: string, extension: string, isRecursive: boolean) =>
    fs.existsSync(path.join(root, dir))
      ? fs
          .readdirSync(path.join(root, dir), { recursive: isRecursive, encoding: 'utf8' })
          .filter((file) => file.endsWith(extension))
          .map((file) => path.join(dir, file))
      : [];
  const packages = fs.readdirSync(path.join(root, 'packages'));
  return [
    ...packages.flatMap((name) =>
      inDir(path.join('packages', name, 'tests', 'fixtures'), '.html', true),
    ),
    // The fetcher's feed fixtures (platsbanken, nvb, getinit, francetravail) hold employer names
    // too; the dashboard's handoff fixture is synthetic and its ids read as real to the check.
    ...inDir(path.join('packages', 'fetcher', 'tests', 'fixtures'), '.json', true),
    ...inDir(BENCH_FIXTURES, '.json', false),
  ].sort();
}

function main(): void {
  const { values, positionals } = parseArgs({
    options: { check: { type: 'boolean', default: false }, names: { type: 'string' } },
    allowPositionals: true,
  });
  const root = path.join(import.meta.dirname, '..');
  const known = values.names ? parseNamesFile(fs.readFileSync(values.names, 'utf8')) : [];
  const files =
    positionals.length > 0
      ? positionals.map((file) => path.resolve(file))
      : listFixtures(root).map((file) => path.join(root, file));
  let dirty = 0;
  for (const file of files) {
    const { text, changed } = scrubFixture(fs.readFileSync(file, 'utf8'), known);
    if (changed.length === 0) continue;
    dirty += 1;
    console.log(
      `${values.check ? 'unscrubbed' : 'scrubbed'} ${path.relative(root, file)}: ${changed.join(', ')}`,
    );
    if (!values.check) fs.writeFileSync(file, text);
  }
  console.log(
    `${dirty} of ${files.length} fixture(s) ${values.check ? 'still hold real data' : 'rewritten'}`,
  );
  if (values.check && dirty > 0) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
