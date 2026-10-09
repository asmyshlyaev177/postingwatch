import fs from 'node:fs';
import { applyEdits, modify } from 'jsonc-parser';
import { config, rebuildConfig, reloadSettingsFile, settingsFile } from './config.js';
import { log } from './debug.js';
import { knownCompanies, knownLocations } from './jobs.js';
import { supportedLanguages } from './language.js';
import { gazetteerNames } from './location/gazetteer-names.js';
import { MULTILINE_KEYS, settingsUpdate } from './settings-schema.js';
import { PAID_MODEL_NOTE } from './tested-models.js';
import type {
  SecretKey,
  SettingKey,
  Settings,
  SettingsUpdate,
  SettingsView,
} from './settings-schema.js';

export * from './settings-schema.js';

const ENV_KEYS: Record<SettingKey, string> = {
  maxAgeDays: 'MAX_AGE_DAYS',
  workTypes: 'WORK_TYPES',
  keywords: 'KEYWORDS',
  minKeywords: 'MIN_KEYWORDS',
  googleSearchKeywords: 'GOOGLE_SEARCH_KEYWORDS',
  stopWords: 'STOP_WORDS',
  areas: 'AREAS',
  relevantAreas: 'RELEVANT_AREAS',
  minRelevantShare: 'MIN_RELEVANT_SHARE',
  blacklistedCompanies: 'BLACKLISTED_COMPANIES',
  allowedLanguages: 'ALLOWED_LANGUAGES',
  allowedLocations: 'ALLOWED_LOCATIONS',
  excludedLocations: 'EXCLUDED_LOCATIONS',
  minMonthlySalaryUsd: 'MIN_MONTHLY_SALARY_USD',
  remoteScopeMinLocations: 'REMOTE_SCOPE_MIN_LOCATIONS',
  ghostAsDropped: 'GHOST_AS_DROPPED',
  mergedPrompt: 'MERGED_PROMPT',
  humanInput: 'HUMAN_INPUT',
  jobSites: 'JOB_SITES',
  openrouterApiKey: 'OPENROUTER_API_KEY',
  openrouterPaidModel: 'OPENROUTER_PAID_MODEL',
  telegramEnabled: 'TELEGRAM_ENABLED',
  telegramBotToken: 'TELEGRAM_BOT_TOKEN',
  telegramChatId: 'TELEGRAM_CHAT_ID',
  emailEnabled: 'EMAIL_ENABLED',
  notifyTo: 'NOTIFY_TO',
  notifyFrom: 'NOTIFY_FROM',
  smtpHost: 'SMTP_HOST',
  smtpPort: 'SMTP_PORT',
  smtpSecure: 'SMTP_SECURE',
  smtpUser: 'SMTP_USER',
  smtpPass: 'SMTP_PASS',
};

/**
 * What the settings form offers as suggestions. Every list is something this
 * process can vouch for, so a chosen value cannot miss what it is matched against.
 */
export function readOptions(): { languages: string[]; locations: string[]; companies: string[] } {
  const seen = knownLocations();
  return {
    languages: supportedLanguages(),
    // Places already on record first: they are what this install actually sees.
    locations: [...new Set([...seen, ...gazetteerNames()])],
    companies: knownCompanies(),
  };
}

/** What the dashboard renders, from the live config rather than from the file. */
export function readSettings(): SettingsView {
  return {
    maxAgeDays: config.maxAgeDays,
    workTypes: config.workTypes,
    keywords: config.keywords,
    minKeywords: config.minKeywords,
    googleSearchKeywords: config.googleSearchKeywords,
    stopWords: config.stopWords,
    areas: config.areas,
    relevantAreas: config.relevantAreas,
    minRelevantShare: config.minRelevantShare,
    blacklistedCompanies: config.blacklistedCompanies,
    allowedLanguages: config.allowedLanguages,
    allowedLocations: config.allowedLocations,
    excludedLocations: config.excludedLocations,
    minMonthlySalaryUsd: config.minMonthlySalaryUsd,
    remoteScopeMinLocations: config.remoteScopeMinLocations,
    ghostAsDropped: config.ghostAsDropped,
    mergedPrompt: config.mergedPrompt,
    humanInput: config.humanInput,
    jobSites: config.jobSites,
    openrouterApiKey: '',
    openrouterPaidModel: config.openrouter.paidModel,

    telegramEnabled: config.telegram.enabled,
    telegramBotToken: '',
    telegramChatId: config.telegram.chatId,

    emailEnabled: config.notify.enabled,
    notifyTo: config.notify.to,
    notifyFrom: config.notify.from,
    smtpHost: config.smtp.host,
    smtpPort: config.smtp.port,
    smtpSecure: config.smtp.secure,
    smtpUser: config.smtp.user,
    smtpPass: '',

    secretsSet: {
      openrouterApiKey: Boolean(config.openrouter.apiKey),
      telegramBotToken: Boolean(config.telegram.botToken),
      smtpPass: Boolean(config.smtp.pass),
    },
  };
}

const toEnvValue = (value: Settings[SettingKey], envKey: string): string => {
  if (!Array.isArray(value)) return String(value);
  return value.join(MULTILINE_KEYS.has(envKey) ? '\n' : ',');
};

/** Prose goes in as its lines, so the file shows the newlines instead of one
 *  escaped run. A single line stays a plain string. */
const toFileValue = (value: Settings[SettingKey], envKey: string): unknown =>
  MULTILINE_KEYS.has(envKey) && typeof value === 'string' && value.includes('\n')
    ? value.split('\n')
    : value;

const HEADER = `// JobBot settings, edited here or from the dashboard.
// This file wins over the same keys in .env; an explicit VAR=x still wins over
// both. Everything not listed here stays in .env. Gitignored: it holds secrets.
`;

/** Keyed by the file's own key, so a note sits beside what it describes. */
const NOTES: Record<string, string> = {
  MAX_AGE_DAYS: 'Ignore postings older than this many days. 0 = no limit.',
  WORK_TYPES: 'remote, hybrid, on-site. Empty accepts any.',
  KEYWORDS: 'A posting must hold MIN_KEYWORDS of these.',
  MIN_KEYWORDS:
    'Distinct keywords the title and page must hold together. Spellings of one count once (React, react.js); past the list, all of them. 0 lets any posting through.',
  GOOGLE_SEARCH_KEYWORDS: 'For the Google ATS sweep; several are quoted and ORed together.',
  STOP_WORDS:
    'Rejects a title holding one as a whole word: "Java" also rejects "Java/Kotlin", not "JavaScript".',
  AREAS:
    'What the model sorts a posting into, a "label: what belongs to it" line each, tried in order; a posting fitting none is other. // starts a note.',
  RELEVANT_AREAS: 'The areas a posting must fall into. Empty turns the relevance gate off.',
  MIN_RELEVANT_SHARE:
    'Of the 100 points the model splits across the areas by duties, how many the relevant areas must hold together. 0 disables.',
  BLACKLISTED_COMPANIES: 'Dropped before dedup. Word-boundary, case-insensitive.',
  ALLOWED_LANGUAGES: 'Full names, e.g. English. Empty disables the check.',
  ALLOWED_LOCATIONS: 'Where you can work from: hybrid/on-site must name one.',
  EXCLUDED_LOCATIONS: 'Matched against the location the classifier detected.',
  MIN_MONTHLY_SALARY_USD: 'Monthly USD floor. A posting stating no pay is kept. 0 disables.',
  REMOTE_SCOPE_MIN_LOCATIONS: 'Regions a limited posting must name to count as cross-border.',
  GHOST_AS_DROPPED:
    'Show likely ghost jobs as dropped and never notify them. Nothing stored changes.',
  MERGED_PROMPT: 'One prompt per job answering every gate. Blank turns the model gates off.',
  HUMAN_INPUT: 'Bezier mouse moves and real key events. Costs 1-3s per page.',
  JOB_SITES:
    'Listing pages the fetcher walks, one per line. A line starting with // is a comment it skips.',
  OPENROUTER_API_KEY: 'Needed while MERGED_PROMPT is set; without it, postings wait in the queue.',
  OPENROUTER_PAID_MODEL: PAID_MODEL_NOTE,
  TELEGRAM_ENABLED: 'Unset follows the credentials below.',
  TELEGRAM_BOT_TOKEN: '',
  TELEGRAM_CHAT_ID: '',
  EMAIL_ENABLED: 'Unset follows NOTIFY_TO.',
  NOTIFY_TO: 'Digest recipient. Blank disables email.',
  NOTIFY_FROM: '',
  SMTP_HOST: '',
  SMTP_PORT: '',
  SMTP_SECURE: 'TLS on connect (port 465). STARTTLS on 587 stays false.',
  SMTP_USER: '',
  SMTP_PASS: '',
};

/** A read blanks the secrets; seeding the file must keep them. */
const storedSecrets = (): Record<SecretKey, string> => ({
  openrouterApiKey: config.openrouter.apiKey,
  telegramBotToken: config.telegram.botToken,
  smtpPass: config.smtp.pass,
});

/** Every key with its note, from whatever .env and the defaults currently provide, so
 *  nothing has to be migrated by hand. */
function seedFile(): string {
  const current: Settings = { ...readSettings(), ...storedSecrets() };
  const body = (Object.keys(ENV_KEYS) as SettingKey[])
    .map((field) => {
      const key = ENV_KEYS[field];
      const note = NOTES[key] ? `  // ${NOTES[key]}\n` : '';
      return `${note}  ${JSON.stringify(key)}: ${JSON.stringify(toFileValue(current[field], key), null, 2).replace(/\n/g, '\n  ')}`;
    })
    .join(',\n\n');
  return `${HEADER}{\n${body}\n}\n`;
}

// Owner-only: the file holds the API key, the bot token and the SMTP password.
const SETTINGS_FILE_MODE = 0o600;

/** Rename, not a direct write: the file holds the live secrets, and a torn write loses them. */
function saveFile(text: string): void {
  const temp = `${settingsFile}.tmp`;
  fs.writeFileSync(temp, text, { mode: SETTINGS_FILE_MODE });
  // `mode` applies only when the write creates the file, and a crash can leave one behind.
  fs.chmodSync(temp, SETTINGS_FILE_MODE);
  fs.renameSync(temp, settingsFile);
}

/** A hand edit to settings.jsonc applied to the running process, so the next fetch run and
 *  the form both see the file as it stands; .env and keys set in the shell stay as they are. */
export function reloadSettings(): void {
  if (reloadSettingsFile()) return;
  log(`[settings] ${settingsFile} does not parse; keeping the settings in use`, 'warn');
}

/** Seeds settings.jsonc when it is missing, so a fresh install has every key, the job
 *  sites included, to read and edit. False when the file was already there. */
export function ensureSettingsFile(): boolean {
  if (fs.existsSync(settingsFile)) return false;
  saveFile(seedFile());
  return true;
}

const EDIT_FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2 } };

/** Persist to settings.jsonc, then apply to the running process. The file is
 *  edited key by key, so its comments and any hand-added key survive. */
export function writeSettings(update: SettingsUpdate): SettingsView {
  // Parsed here rather than only at the route: a bad value would otherwise
  // reach the file and the live config through any other caller.
  const clean = settingsUpdate.parse(update);
  let text = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : seedFile();
  const applied: [string, string][] = [];

  for (const [field, value] of Object.entries(clean) as [SettingKey, Settings[SettingKey]][]) {
    if (value === undefined) continue;
    const envKey = ENV_KEYS[field];
    text = applyEdits(text, modify(text, [envKey], toFileValue(value, envKey), EDIT_FORMAT));
    applied.push([envKey, toEnvValue(value, envKey)]);
  }

  saveFile(text);

  for (const [envKey, envValue] of applied) process.env[envKey] = envValue;
  rebuildConfig();
  log(`[settings] updated ${applied.map(([k]) => k).join(', ')}`);
  return readSettings();
}
