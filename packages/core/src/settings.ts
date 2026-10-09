import fs from 'node:fs';
import { applyEdits, modify, parseTree } from 'jsonc-parser';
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

/** Each setting's key in settings.jsonc, and in the environment a fetch run is handed. */
export const ENV_KEYS: Record<SettingKey, string> = {
  maxAgeDays: 'MAX_AGE_DAYS',
  workTypes: 'WORK_TYPES',
  keywords: 'KEYWORDS',
  minKeywords: 'MIN_KEYWORDS',
  googleSearchKeywords: 'GOOGLE_SEARCH_KEYWORDS',
  googleSearchMatch: 'GOOGLE_SEARCH_MATCH',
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
  telegramStreamEntries: 'TELEGRAM_STREAM_ENTRIES',
  emailEnabled: 'EMAIL_ENABLED',
  notifyTo: 'NOTIFY_TO',
  notifyFrom: 'NOTIFY_FROM',
  smtpHost: 'SMTP_HOST',
  smtpPort: 'SMTP_PORT',
  smtpSecure: 'SMTP_SECURE',
  smtpUser: 'SMTP_USER',
  smtpPass: 'SMTP_PASS',

  scrapeWorkers: 'SCRAPE_WORKERS',
  fetchWorkers: 'FETCH_WORKERS',
  maxDetailFetches: 'MAX_DETAIL_FETCHES',
  maxExtractChars: 'MAX_EXTRACT_CHARS',
  seenTtlDays: 'SEEN_TTL_DAYS',
  atsBoardsPerRun: 'ATS_BOARDS_PER_RUN',
  atsBoardConcurrency: 'ATS_BOARD_CONCURRENCY',
  atsBoardMaxMisses: 'ATS_BOARD_MAX_MISSES',
  browserPath: 'BROWSER_PATH',
  chromeUserDataDir: 'CHROME_USER_DATA_DIR',
  chromeCdpUrl: 'CHROME_CDP_URL',
  windowClass: 'WINDOW_CLASS',
  searchCdpUrl: 'SEARCH_CDP_URL',
  searchLaunchPort: 'SEARCH_LAUNCH_PORT',
  searchUserDataDir: 'SEARCH_USER_DATA_DIR',
  searchProfileCount: 'SEARCH_PROFILE_COUNT',
  searchesPerProfile: 'SEARCHES_PER_PROFILE',
  searchDiskCacheMb: 'SEARCH_DISK_CACHE_MB',
  searchMonitor: 'SEARCH_MONITOR',
  searchWindowPosition: 'SEARCH_WINDOW_POSITION',
  searchWindowSize: 'SEARCH_WINDOW_SIZE',
  botBypassMode: 'BOT_BYPASS_MODE',
  botManualTimeoutMs: 'BOT_MANUAL_TIMEOUT_MS',
  botSettleTimeoutMs: 'BOT_SETTLE_TIMEOUT_MS',
  botFocusTab: 'BOT_FOCUS_TAB',
  openrouterUrl: 'OPENROUTER_URL',
  llmTimeoutMs: 'LLM_TIMEOUT_MS',
  llmMaxPageChars: 'LLM_MAX_PAGE_CHARS',
  llmRetryMs: 'LLM_RETRY_MS',
  classifyWorkers: 'CLASSIFY_WORKERS',
  relevanceMinChars: 'RELEVANCE_MIN_CHARS',
  checkLanguageRequirements: 'CHECK_LANGUAGE_REQUIREMENTS',
  languageDetectChars: 'LANGUAGE_DETECT_CHARS',
  languageMinChars: 'LANGUAGE_MIN_CHARS',
  locationLlmFallback: 'LOCATION_LLM_FALLBACK',
  simhashThreshold: 'SIMHASH_THRESHOLD',
  siteHealthZeroRuns: 'SITE_HEALTH_ZERO_RUNS',
  notifyDebounceMs: 'NOTIFY_DEBOUNCE_MS',
  fetchActiveTtlMs: 'FETCH_ACTIVE_TTL_MS',
  apiHost: 'API_HOST',
  apiPort: 'DASHBOARD_PORT',
  fetcherApiUrl: 'JOBBOT_API_URL',
  dataDir: 'DATA_DIR',
  portless: 'PORTLESS',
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

/** A path or address as the file holds it, not what it resolves to: a save must not pin the
 *  resolved default into the file. */
const asWritten = (envKey: string): string => process.env[envKey] ?? '';

/** What the dashboard renders, from the live config rather than from the file. */
export function readSettings(): SettingsView {
  return {
    maxAgeDays: config.maxAgeDays,
    workTypes: config.workTypes,
    keywords: config.keywords,
    minKeywords: config.minKeywords,
    googleSearchKeywords: config.googleSearchKeywords,
    googleSearchMatch: config.googleSearchMatch,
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
    telegramStreamEntries: config.telegram.streamEntries,

    emailEnabled: config.notify.enabled,
    notifyTo: config.notify.to,
    notifyFrom: config.notify.from,
    smtpHost: config.smtp.host,
    smtpPort: config.smtp.port,
    smtpSecure: config.smtp.secure,
    smtpUser: config.smtp.user,
    smtpPass: '',

    scrapeWorkers: config.scrapeWorkers,
    fetchWorkers: config.fetchWorkers,
    maxDetailFetches: config.maxDetailFetches,
    maxExtractChars: config.maxExtractChars,
    seenTtlDays: config.seenTtlDays,
    atsBoardsPerRun: config.ats.boardsPerRun,
    atsBoardConcurrency: config.ats.concurrency,
    atsBoardMaxMisses: config.ats.maxMisses,
    browserPath: asWritten('BROWSER_PATH'),
    chromeUserDataDir: asWritten('CHROME_USER_DATA_DIR'),
    chromeCdpUrl: config.chromeCdpUrl,
    windowClass: config.windowClass,
    searchCdpUrl: config.searchCdpUrl,
    searchLaunchPort: config.searchLaunchPort,
    searchUserDataDir: asWritten('SEARCH_USER_DATA_DIR'),
    searchProfileCount: config.searchProfileDirs.length,
    searchesPerProfile: config.searchesPerProfile,
    searchDiskCacheMb: config.searchDiskCacheMb,
    searchMonitor: config.searchMonitor,
    searchWindowPosition: config.searchWindowPosition,
    searchWindowSize: config.searchWindowSize,
    botBypassMode: config.botBypass.mode,
    botManualTimeoutMs: config.botBypass.manualTimeoutMs,
    botSettleTimeoutMs: config.botBypass.settleTimeoutMs,
    botFocusTab: config.botBypass.focusTab,
    openrouterUrl: config.openrouter.url,
    llmTimeoutMs: config.llm.timeoutMs,
    llmMaxPageChars: config.llm.maxPageChars,
    llmRetryMs: config.llmRetryMs,
    classifyWorkers: config.classifyWorkers,
    relevanceMinChars: config.relevanceMinChars,
    checkLanguageRequirements: config.checkLanguageRequirements,
    languageDetectChars: config.languageDetectChars,
    languageMinChars: config.languageMinChars,
    locationLlmFallback: config.locationLlmFallback,
    simhashThreshold: config.simhashTreshold,
    siteHealthZeroRuns: config.siteHealthZeroRuns,
    notifyDebounceMs: config.notifyDebounceMs,
    fetchActiveTtlMs: config.fetchActiveTtlMs,
    apiHost: config.api.host,
    apiPort: config.api.port,
    fetcherApiUrl: asWritten('JOBBOT_API_URL'),
    dataDir: asWritten('DATA_DIR'),
    portless: config.portless,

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

const HEADER = `// JobBot settings, edited here or from the dashboard. A key set in the shell
// (VAR=x pnpm start) wins over this file for that run. Gitignored: it holds secrets.
`;

/** Keyed by the file's own key, so a note sits beside what it describes. */
const NOTES: Record<string, string> = {
  MAX_AGE_DAYS: 'Ignore postings older than this many days. 0 = no limit.',
  WORK_TYPES: 'remote, hybrid, on-site. Empty accepts any.',
  KEYWORDS: 'A posting must hold MIN_KEYWORDS of these.',
  MIN_KEYWORDS:
    'Distinct keywords the title and page must hold together. Spellings of one count once (React, react.js); past the list, all of them. 0 lets any posting through.',
  GOOGLE_SEARCH_KEYWORDS: 'Job titles to search for, combined as GOOGLE_SEARCH_MATCH says.',
  GOOGLE_SEARCH_MATCH:
    '"any": each title is its own search on every board, and an ATS title holding one passes. "all": one search for the titles together, and an ATS title must hold them all.',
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
  MERGED_PROMPT:
    'One prompt per job answering every gate. Blank turns the model gates off. Bench an edit: pnpm --filter @jobbot/llm-bench eval:merged.',
  HUMAN_INPUT: 'Bezier mouse moves and real key events. Costs 1-3s per page.',
  JOB_SITES:
    'Listing pages the fetcher walks, one per line. A line starting with // is a comment it skips.',
  OPENROUTER_API_KEY: 'Needed while MERGED_PROMPT is set; without it, postings wait in the queue.',
  OPENROUTER_PAID_MODEL: PAID_MODEL_NOTE,
  TELEGRAM_ENABLED: 'Unset follows the credentials below.',
  TELEGRAM_BOT_TOKEN: '',
  TELEGRAM_CHAT_ID:
    'Message the bot, then read the chat id at https://api.telegram.org/bot<TOKEN>/getUpdates.',
  TELEGRAM_STREAM_ENTRIES: 'Send each passing job as it passes, not one digest at the end.',
  EMAIL_ENABLED: 'Unset follows NOTIFY_TO.',
  NOTIFY_TO: 'Digest recipient. Blank disables email.',
  NOTIFY_FROM: '',
  SMTP_HOST: '',
  SMTP_PORT: '',
  SMTP_SECURE: 'TLS on connect (port 465). STARTTLS on 587 stays false.',
  SMTP_USER: '',
  SMTP_PASS: 'For Gmail, an App Password: https://myaccount.google.com/apppasswords',

  SCRAPE_WORKERS: 'Sites a fetch run walks at the same time.',
  FETCH_WORKERS: 'Browser tabs reading detail pages at the same time, per site.',
  MAX_DETAIL_FETCHES: 'Detail pages read per site per run, newest listed first.',
  MAX_EXTRACT_CHARS:
    'Page text the fetcher keeps, for the keyword checks; wider than what the model reads.',
  SEEN_TTL_DAYS:
    'Every URL seen is kept so a posting is never read or sent twice. One no board has listed for this many days is forgotten, its job with it once no URL is left, and is read as new if it comes back. 0 = ten times MAX_AGE_DAYS.',
  ATS_BOARDS_PER_RUN: 'ATS boards polled per run, least recently read first. 0 = every board.',
  ATS_BOARD_CONCURRENCY: 'Requests in flight per ATS provider, for the ones publishing no limit.',
  ATS_BOARD_MAX_MISSES:
    'Consecutive 404s before a board leaves the rotation; a network error never counts.',
  BROWSER_PATH: 'A Chromium browser to launch in place of Brave. Blank looks for Brave.',
  CHROME_USER_DATA_DIR:
    'The scraping browser profile. Blank is data/browser-profile; your own Brave profile reuses its logins (close it first).',
  CHROME_CDP_URL:
    'A browser already listening here is used as it is; unreachable, the sidecar launches one.',
  WINDOW_CLASS:
    "One window class for every browser jobbot launches, for a compositor rule. Blank keeps each browser's own.",
  SEARCH_CDP_URL: "The Google sweep's browser, when one already listens here.",
  SEARCH_LAUNCH_PORT: "The port the Google sweep's browser is launched on.",
  SEARCH_USER_DATA_DIR: "The Google sweep's throwaway profile. Blank is data/google-profile.",
  SEARCH_PROFILE_COUNT: 'Aged Google profiles to rotate between, <dir>-1 to -N. 1 = no rotation.',
  SEARCHES_PER_PROFILE:
    'Google queries one profile handles before the sweep rotates, jittered down to 3. Needs a pool.',
  SEARCH_DISK_CACHE_MB: "Disk cache cap per Google profile. 0 = Chromium's default.",
  SEARCH_MONITOR:
    "Where the Google sweep window opens: a name from `xrandr --listmonitors` (Identify monitors in the dashboard) or its index. Linux with an X server only; Hyprland places it by its own window rule; blank = don't pin.",
  SEARCH_WINDOW_POSITION: '"x,y" for the pinned window, over SEARCH_MONITOR.',
  SEARCH_WINDOW_SIZE: '"w,h" for the pinned window. Blank fills the monitor.',
  BOT_BYPASS_MODE:
    'A captcha: off marks the site blocked, auto lets the sidecar click it, manual fronts the tab and waits for you.',
  BOT_MANUAL_TIMEOUT_MS: 'How long a run waits for you to solve a challenge.',
  BOT_SETTLE_TIMEOUT_MS: 'How long a cleared challenge may take to show the page.',
  BOT_FOCUS_TAB: 'Front the challenged tab and raise its window. false for runs nobody watches.',
  OPENROUTER_URL: 'OpenRouter, or the base URL of any OpenAI-compatible API.',
  LLM_TIMEOUT_MS: 'A model call that has not answered in full by then fails.',
  LLM_MAX_PAGE_CHARS:
    'Page text sent to the model per call, URL line included; each one is billed.',
  LLM_RETRY_MS: 'Wait before a posting the model gave no answer for is asked again.',
  CLASSIFY_WORKERS: 'Postings classified at the same time. Applies at the next start.',
  RELEVANCE_MIN_CHARS:
    'Page text under this is not shown to the model; the posting is kept and the other checks still apply.',
  CHECK_LANGUAGE_REQUIREMENTS: 'Drop a posting that requires a language outside ALLOWED_LANGUAGES.',
  LANGUAGE_DETECT_CHARS: 'Page text fed to the language detector.',
  LANGUAGE_MIN_CHARS: 'Shorter text goes to cld3, longer to franc.',
  LOCATION_LLM_FALLBACK:
    'Ask the model where a place the gazetteer cannot pin is, while EXCLUDED_LOCATIONS is set.',
  SIMHASH_THRESHOLD: 'Bits apart two postings may be and still count as one copy, 0 to 128.',
  SITE_HEALTH_ZERO_RUNS: "Runs with no link in a row before the dashboard flags a site's handler.",
  NOTIFY_DEBOUNCE_MS: 'Quiet period with nothing submitted or settling before the digest goes out.',
  FETCH_ACTIVE_TTL_MS: 'How long a run that never reported its end holds the digest back.',
  API_HOST:
    'Bind address. 0.0.0.0 lets a phone on the LAN in; the API has no auth. Applies at the next start.',
  DASHBOARD_PORT: 'The API port, which also serves the dashboard. Applies at the next start.',
  JOBBOT_API_URL: 'Where the fetcher submits. Blank is the API these settings start, on loopback.',
  DATA_DIR:
    'Where the store, the logs and the browser profiles live. Blank is <repo>/data. Applies at the next start.',
  PORTLESS:
    'Also serve the dashboard at http://jobbot.localhost:1355 through a portless proxy. Applies at the next start.',
};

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
  const note = NOTES[envKey];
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

/** Persist to settings.jsonc, then apply to the running process. */
export function writeSettings(update: SettingsUpdate): SettingsView {
  // Parsed here rather than only at the route: a bad value would otherwise
  // reach the file and the live config through any other caller.
  const clean = settingsUpdate.parse(update);
  const entries = (Object.entries(clean) as [SettingKey, Settings[SettingKey]][]).filter(
    ([, value]) => value !== undefined,
  );

  saveFile(setKeys(currentFileText(), entries));

  for (const [field, value] of entries) {
    process.env[ENV_KEYS[field]] = toEnvValue(value, ENV_KEYS[field]);
  }
  rebuildConfig();
  log(`[settings] updated ${entries.map(([field]) => ENV_KEYS[field]).join(', ')}`);
  return readSettings();
}
