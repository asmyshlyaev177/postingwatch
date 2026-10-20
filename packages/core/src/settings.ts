import fs from 'node:fs';
import { applyEdits, modify, parseTree } from 'jsonc-parser';
import { config, rebuildConfig, reloadSettingsFile, settingsFile } from './config.js';
import { log } from './debug.js';
import { knownCompanies, knownLocations } from './jobs.js';
import { supportedLanguages } from './language.js';
import { gazetteerNames } from './location/gazetteer-names.js';
import {
  MULTILINE_KEYS,
  SECRET_DESTINATIONS,
  SECRET_KEYS,
  settingsUpdate,
} from './settings-schema.js';
import { ENV_KEYS, noteFor, readSettingsFromEnv, toEnvValue } from './settings-registry.js';
import type {
  SecretKey,
  SettingKey,
  Settings,
  SettingsUpdate,
  SettingsView,
} from './settings-schema.js';

export * from './settings-schema.js';
export { ENV_KEYS } from './settings-registry.js';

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

/** What the dashboard renders: every setting as the environment holds it, the secrets blanked. */
export function readSettings(): SettingsView {
  return {
    ...readSettingsFromEnv(process.env),
    openrouterApiKey: '',
    telegramBotToken: '',
    smtpPass: '',
    secretsSet: {
      openrouterApiKey: Boolean(config.openrouter.apiKey),
      telegramBotToken: Boolean(config.telegram.botToken),
      smtpPass: Boolean(config.smtp.pass),
    },
  };
}

/** Prose goes in as its lines, so the file shows the newlines instead of one
 *  escaped run. A single line stays a plain string. */
const toFileValue = (value: Settings[SettingKey], envKey: string): unknown =>
  MULTILINE_KEYS.has(envKey) && typeof value === 'string' && value.includes('\n')
    ? value.split('\n')
    : value;

const HEADER = `// PostingWatch settings, edited here or from the dashboard. A key set in the shell
// (VAR=x pnpm start) wins over this file for that run. Gitignored: it holds secrets.
`;

/** A read blanks the secrets; seeding the file must keep them. */
const storedSecrets = (): Record<SecretKey, string> => ({
  openrouterApiKey: config.openrouter.apiKey,
  telegramBotToken: config.telegram.botToken,
  smtpPass: config.smtp.pass,
});

/** Every key with its note, from whatever the shell and the defaults currently provide. */
function seedFile(): string {
  const current: Settings = { ...readSettings(), ...storedSecrets() };
  const body = (Object.keys(ENV_KEYS) as SettingKey[])
    .map((field) => {
      const key = ENV_KEYS[field];
      const note = noteFor(key) ? `  // ${noteFor(key)}\n` : '';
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
 *  the form both see the file as it stands; keys set in the shell stay as they are. */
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

const KEY_ORDER = Object.values(ENV_KEYS);

/** The keys the file holds, in its own order. */
const fileKeys = (text: string): string[] =>
  (parseTree(text)?.children ?? []).flatMap((prop) => {
    const name = prop.children?.[0]?.value;
    return typeof name === 'string' ? [name] : [];
  });

/** A key a file written before it existed lacks: it goes where a seeded file puts it, note included. */
function insertKey(text: string, envKey: string, value: unknown): string {
  const rank = KEY_ORDER.indexOf(envKey);
  const getInsertionIndex = (props: string[]) =>
    props.filter((p) => KEY_ORDER.indexOf(p) !== -1 && KEY_ORDER.indexOf(p) < rank).length;
  const inserted = applyEdits(
    text,
    modify(text, [envKey], value, { ...EDIT_FORMAT, getInsertionIndex }),
  );
  const note = noteFor(envKey);
  return note
    ? inserted.replace(
        `\n  ${JSON.stringify(envKey)}:`,
        `\n  // ${note}\n  ${JSON.stringify(envKey)}:`,
      )
    : inserted;
}

/** The file text with these values set, key by key, so its comments and any
 *  hand-added key survive. */
function setKeys(text: string, entries: [SettingKey, Settings[SettingKey]][]): string {
  for (const [field, value] of entries) {
    const envKey = ENV_KEYS[field];
    const fileValue = toFileValue(value, envKey);
    text = fileKeys(text).includes(envKey)
      ? applyEdits(text, modify(text, [envKey], fileValue, EDIT_FORMAT))
      : insertKey(text, envKey, fileValue);
  }
  return text;
}

const currentFileText = (): string =>
  fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : seedFile();

/** A save that would send a stored secret to a new address without the secret retyped. */
export class SecretDestinationError extends Error {
  override name = 'SecretDestinationError';
}

/** Compared as the value reads back, so a blank that means the default is no change. */
function isChangedBy(clean: SettingsUpdate, field: SettingKey, current: Settings): boolean {
  const value = clean[field];
  if (value === undefined) return false;
  const envKey = ENV_KEYS[field];
  const next = readSettingsFromEnv({ ...process.env, [envKey]: toEnvValue(value, envKey) });
  return next[field] !== current[field];
}

/** Each destination this update moves, with the stored secret it would carry there unretyped. */
function findUnconfirmedMoves(clean: SettingsUpdate): [SecretKey, SettingKey][] {
  const current = readSettingsFromEnv(process.env);
  const stored = storedSecrets();
  return SECRET_KEYS.flatMap((secret) => {
    if (!stored[secret] || clean[secret]) return [];
    const destinations: readonly SettingKey[] = SECRET_DESTINATIONS[secret];
    return destinations
      .filter((field) => isChangedBy(clean, field, current))
      .map((field): [SecretKey, SettingKey] => [secret, field]);
  });
}

function assertSecretsKeepTheirAddress(clean: SettingsUpdate): void {
  const [move] = findUnconfirmedMoves(clean);
  if (!move) return;
  const [secret, field] = move.map((key) => ENV_KEYS[key]);
  throw new SecretDestinationError(
    `Changing ${field} sends the stored ${secret} to the new address, so enter ${secret} again in the same save.`,
  );
}

/** Persist to settings.jsonc, then apply to the running process. */
export function writeSettings(update: SettingsUpdate): SettingsView {
  // Parsed and guarded here rather than only at the route: a bad value would
  // otherwise reach the file and the live config through any other caller.
  const clean = settingsUpdate.parse(update);
  assertSecretsKeepTheirAddress(clean);
  const entries = (Object.entries(clean) as [SettingKey, Settings[SettingKey]][]).filter(
    ([, value]) => value !== undefined,
  );
  // An empty save is a no-op, so it neither rewrites the file nor logs an empty `updated` line.
  if (entries.length === 0) return readSettings();

  saveFile(setKeys(currentFileText(), entries));

  for (const [field, value] of entries) {
    process.env[ENV_KEYS[field]] = toEnvValue(value, ENV_KEYS[field]);
  }
  rebuildConfig();
  log(`[settings] updated ${entries.map(([field]) => ENV_KEYS[field]).join(', ')}`);
  return readSettings();
}
