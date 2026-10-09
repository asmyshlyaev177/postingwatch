import { z } from 'zod';
import { getAreaLineProblems } from './area-lines.js';
import { getSiteLines, isWebAddress, quoteLine } from './job-site-lines.js';

// Imports nothing but zod and two import-free line modules: the API re-exports this file,
// so anything reachable from here lands in the dashboard's typecheck (see CLAUDE.md).

/** The knobs that change with a search rather than with a deployment; the rest
 *  of .env stays hand-edited. */

const WORK_TYPES = ['remote', 'hybrid', 'on-site'] as const;

/** Trimmed, blanks dropped: a trailing comma in the form is not an empty entry. */
const list = z.preprocess(
  (v) => (Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : v),
  z.array(z.string().min(1)).max(500),
);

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

export const settings = z.object({
  maxAgeDays: count.max(3650),
  workTypes: z.array(z.enum(WORK_TYPES)).max(WORK_TYPES.length),
  keywords: list,
  minKeywords: count.max(20),
  googleSearchKeywords: list,
  stopWords: list,
  areas: areaLines,
  relevantAreas: list,
  minRelevantShare: count.max(100),
  blacklistedCompanies: list,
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
});

export type Settings = z.infer<typeof settings>;
export type SettingKey = keyof Settings;

/**
 * Stored as an array of lines so the file keeps real newlines rather than one
 * escaped run. Joined with "\n", never ",": a prompt or a URL may hold a comma.
 */
export const MULTILINE_KEYS = new Set(['MERGED_PROMPT', 'JOB_SITES', 'AREAS']);

/** Write-only: a read returns '' for these and reports only whether one is set. */
export const SECRET_KEYS = ['openrouterApiKey', 'telegramBotToken', 'smtpPass'] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];

/** A patch: what it leaves out keeps its stored value, secrets included. */
export const settingsUpdate = settings.partial();
export type SettingsUpdate = z.infer<typeof settingsUpdate>;

export const settingsView = settings.extend({
  /** Whether a secret is stored, since its value never leaves the server. */
  secretsSet: z.record(z.enum(SECRET_KEYS), z.boolean()),
});
export type SettingsView = z.infer<typeof settingsView>;
