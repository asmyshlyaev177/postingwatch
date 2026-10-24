import { z } from 'zod';
import { getAreaLineProblems } from './area-lines.js';
import { BOT_BYPASS_MODES } from './bot-bypass-modes.js';
import { BROWSER_CONTAINER_MODES } from './browser-container-modes.js';
import { MAX_FETCH_EVERY_MINUTES, MIN_FETCH_EVERY_MINUTES } from './fetch-interval.js';
import { SITE_SCOPES } from './job-site-catalog.js';
import { getSiteLines, isWebAddress, quoteLine } from './job-site-lines.js';
import { validatePrescreenPrompt } from './prescreen-prompt.js';
import { SEARCH_MATCHES } from './search-match.js';
import { getRegexEntryProblem } from './url-regex-entry.js';
import { WORK_TYPES } from './work-types.js';

// Imports nothing but zod and import-free line modules: the API re-exports this file,
// so anything reachable from here lands in the dashboard's typecheck (see CLAUDE.md).

/** Every setting, typed: the file, the form and a fetch run's environment all go through it. */

/** Trimmed, blanks dropped: a trailing comma in the form is not an empty entry. */
export const list = z.preprocess(
  (v) => (Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : v),
  z.array(z.string().min(1)).max(500),
);

/** A `re:` entry must compile and must not match every link, or the matcher skips it. */
const urlList = list.superRefine((entries, ctx) => {
  for (const problem of entries.map(getRegexEntryProblem)) {
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  }
});

/** Each item goes into a Google query as a quoted phrase, and Google has no escape inside one. */
const googleTerms = list.superRefine((items, ctx) => {
  items.forEach((item, index) => {
    if (!item.includes('"')) return;
    ctx.addIssue({
      code: 'custom',
      path: [index],
      message: `no double quotes: Google cannot escape one inside a phrase, and a stray quote drops the date bound from the search (${item})`,
    });
  });
});

const line = z.string().trim().max(500);
const count = z.number().int().min(0);

/** One word of plain characters: a key goes into an Authorization header as it is. */
export const API_KEY_PATTERN = /^[\x21-\x7e]*$/;
export const apiKey = line.regex(API_KEY_PATTERN, 'a key is one word, with no space or line break');

/** The fetch run is handed this as an environment variable. Windows caps one at 32,767
 *  characters and Linux at 128 KB, which 32,000 UTF-16 units stay under in UTF-8. */
const ENV_TEXT_MAX = 32_000;
const envText = z
  .string()
  .max(
    ENV_TEXT_MAX,
    `at most ${ENV_TEXT_MAX} characters: a fetch run is handed it as an environment variable`,
  );

// Past this, a pasted page would make the 400 as long as the page.
const REPORTED_LINES_MAX = 5;

/** The first few problems, then a count: never one issue per line of a paste. */
function reportLines(ctx: z.RefinementCtx, messages: string[]): void {
  for (const message of messages.slice(0, REPORTED_LINES_MAX)) {
    ctx.addIssue({ code: 'custom', message });
  }
  if (messages.length > REPORTED_LINES_MAX) {
    ctx.addIssue({
      code: 'custom',
      message: `and ${messages.length - REPORTED_LINES_MAX} more lines like them`,
    });
  }
}

/** Listing pages, one per line; a comment line keeps a note or a site switched off. */
const jobSites = envText.superRefine((text, ctx) => {
  const bad = getSiteLines(text).filter((siteLine) => !isWebAddress(siteLine.text));
  reportLines(
    ctx,
    bad.map((l) => `line ${l.number} is not a web address: ${quoteLine(l.text)}`),
  );
});

/** The areas the model sorts a posting into, a `label: definition` line each (area-lines.ts). */
const areaLines = envText.superRefine((text, ctx) => {
  reportLines(
    ctx,
    getAreaLineProblems(text).map((p) => p.message),
  );
});

/** The pre-screen's questions, a `# field` section each (prescreen-prompt.ts); blank is the shipped wording. */
const prescreenPrompt = envText.superRefine((text, ctx) => {
  const problem = validatePrescreenPrompt(text);
  if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
});

const port = z.number().int().min(1).max(65_535);
const ms = z.number().int().min(0).max(86_400_000);
const webAddress = line.refine(isWebAddress, 'not a web address');
/** "x,y" for a window position or "w,h" for its size; blank leaves it to the monitor. */
const pair = line.regex(/^(\d+,\d+)?$/, 'two numbers separated by a comma, or blank');

export const settings = z.object({
  maxAgeDays: count.max(3650),
  workTypes: z.array(z.enum(WORK_TYPES)).max(WORK_TYPES.length),
  keywords: list,
  minKeywords: count.max(20),
  googleSearchKeywords: googleTerms,
  googleSearchMatch: z.enum(SEARCH_MATCHES),
  googleExcludedCompanies: googleTerms,
  stopWords: list,
  areas: areaLines,
  relevantAreas: list,
  minRelevantShare: count.max(100),
  blacklistedCompanies: list,
  blacklistedUrls: urlList,
  allowedLanguages: list,
  allowedLocations: list,
  excludedLocations: list,
  minMonthlySalaryUsd: count.max(10_000_000),
  remoteScopeMinLocations: count.max(50),
  ghostAsDropped: z.boolean(),
  mergedPrompt: envText,
  humanInput: z.boolean(),
  jobSites,
  openrouterApiKey: apiKey,
  openrouterPaidModel: line,
  prescreenModel: line,
  extractModel: line,
  prescreenPrompt,

  telegramEnabled: z.boolean(),
  telegramBotToken: line,
  telegramChatId: line,

  emailEnabled: z.boolean(),
  notifyTo: line,
  notifyFrom: line,
  smtpHost: line,
  smtpPort: z.number().int().min(1).max(65_535),
  smtpSecure: z.boolean(),
  smtpUser: line,
  smtpPass: line,

  // The rest reached the process from .env until 2026-10-09: the dashboard's Advanced tab.
  scrapeWorkers: z.number().int().min(1).max(20),
  fetchWorkers: z.number().int().min(1).max(20),
  maxDetailFetches: z.number().int().min(1).max(10_000),
  maxExtractChars: z.number().int().min(1_000).max(1_000_000),
  seenTtlDays: count.max(3650),
  atsBoardsPerRun: count.max(100_000),
  atsBoardConcurrency: z.number().int().min(1).max(50),
  atsBoardMaxMisses: z.number().int().min(1).max(100),
  browserPath: line,
  chromeUserDataDir: line,
  chromeCdpUrl: webAddress,
  windowClass: line,
  browserContainer: z.enum(BROWSER_CONTAINER_MODES),
  searchCdpUrl: webAddress,
  searchLaunchPort: port,
  searchUserDataDir: line,
  searchProfileCount: z.number().int().min(1).max(50),
  searchesPerProfile: z.number().int().min(1).max(100),
  searchDiskCacheMb: count.max(100_000),
  searchMonitor: line,
  searchWindowPosition: pair,
  searchWindowSize: pair,
  botBypassMode: z.enum(BOT_BYPASS_MODES),
  botManualTimeoutMs: ms,
  botSettleTimeoutMs: ms,
  botFocusTab: z.boolean(),
  openrouterUrl: webAddress,
  llmTimeoutMs: z.number().int().min(1_000).max(86_400_000),
  llmMaxPageChars: z.number().int().min(1_000).max(1_000_000),
  llmRetryMs: ms,
  classifyWorkers: z.number().int().min(1).max(50),
  relevanceMinChars: count.max(100_000),
  checkLanguageRequirements: z.boolean(),
  languageDetectChars: z.number().int().min(100).max(100_000),
  languageMinChars: count.max(100_000),
  locationLlmFallback: z.boolean(),
  simhashThreshold: count.max(128),
  siteHealthZeroRuns: z.number().int().min(1).max(100),
  notifyDebounceMs: ms,
  fetchActiveTtlMs: ms,
  telegramStreamEntries: z.boolean(),
  apiHost: z.string().trim().min(1).max(255),
  apiPort: port,
  fetcherApiUrl: line.refine((v) => v === '' || isWebAddress(v), 'not a web address'),
  dataDir: line,
  portless: z.boolean(),
  fetchEveryMinutes: z.number().int().min(MIN_FETCH_EVERY_MINUTES).max(MAX_FETCH_EVERY_MINUTES),
  fetchScheduleEnabled: z.boolean(),
});

export type Settings = z.infer<typeof settings>;
export type SettingKey = keyof Settings;

/**
 * Stored as an array of lines so the file keeps real newlines rather than one
 * escaped run. Joined with "\n", never ",": a prompt or a URL may hold a comma.
 */
export const MULTILINE_KEYS = new Set([
  'MERGED_PROMPT',
  'JOB_SITES',
  'AREAS',
  'PRESCREEN_PROMPT',
  'BLACKLISTED_URLS',
  'BLACKLISTED_COMPANIES',
  'EXCLUDED_LOCATIONS',
]);

/** The lists a job's page can add its company, website or place to. */
export const BLOCK_LIST_KEYS = [
  'blacklistedCompanies',
  'blacklistedUrls',
  'excludedLocations',
] as const;
export type BlockListKey = (typeof BLOCK_LIST_KEYS)[number];

/** Write-only: a read returns '' for these and reports only whether one is set. */
export const SECRET_KEYS = ['openrouterApiKey', 'telegramBotToken', 'smtpPass'] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

/** The settings that decide where each secret is sent. A read blanks the secrets, so pointing
 *  one at a new server is the only way to read it: such a change needs the secret retyped. */
export const SECRET_DESTINATIONS = {
  openrouterApiKey: ['openrouterUrl'],
  smtpPass: ['smtpHost', 'smtpPort', 'smtpSecure'],
  // Its address is TELEGRAM_API_BASE, read from the environment only, never written here.
  telegramBotToken: [],
} as const satisfies Record<SecretKey, readonly SettingKey[]>;

/** A patch: what it leaves out keeps its stored value, secrets included. */
export const settingsUpdate = settings.partial();
export type SettingsUpdate = z.infer<typeof settingsUpdate>;

/** What the setup wizard drafts from a description of the search: the filters, plus which
 *  boards fit. Nothing is saved until the form sends it as a settings update. */
export const searchDraft = settings
  .pick({
    keywords: true,
    googleSearchKeywords: true,
    googleSearchMatch: true,
    stopWords: true,
    areas: true,
    relevantAreas: true,
    workTypes: true,
    allowedLocations: true,
    excludedLocations: true,
    allowedLanguages: true,
    minMonthlySalaryUsd: true,
  })
  .extend({ siteScope: z.enum(SITE_SCOPES) });
export type SearchDraft = z.infer<typeof searchDraft>;

export const settingsView = settings.extend({
  /** Whether a secret is stored, since its value never leaves the server. */
  secretsSet: z.record(z.enum(SECRET_KEYS), z.boolean()),
});
export type SettingsView = z.infer<typeof settingsView>;
