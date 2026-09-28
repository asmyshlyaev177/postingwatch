import { z } from 'zod';

// Imports nothing but zod: the API re-exports this file, so anything reachable
// from here lands in the dashboard's typecheck (see CLAUDE.md).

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

export const settings = z.object({
  maxAgeDays: count.max(3650),
  workTypes: z.array(z.enum(WORK_TYPES)).max(WORK_TYPES.length),
  keywords: list,
  minKeywords: count.max(20),
  googleSearchKeywords: list,
  stopWords: list,
  blacklistedCompanies: list,
  allowedLanguages: list,
  allowedLocations: list,
  excludedLocations: list,
  minMonthlySalaryUsd: count.max(10_000_000),
  remoteScopeMinLocations: count.max(50),
  ghostAsDropped: z.boolean(),
  mergedPrompt: z.string().max(100_000),
  humanInput: z.boolean(),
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
 * Prose, not a list: stored as an array of lines so the file keeps real
 * newlines rather than one escaped run. Joined with "\n", never ",".
 */
export const MULTILINE_KEYS = new Set(['MERGED_PROMPT']);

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
