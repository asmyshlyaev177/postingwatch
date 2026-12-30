import { DEFAULT_API_PORT } from './api-address.js';
import { DEFAULT_AREAS, DEFAULT_RELEVANT_AREAS } from './area-lines.js';
import { parseBotBypassMode } from './bot-bypass-modes.js';
import { parseBrowserContainerMode } from './browser-container-modes.js';
import { DEFAULT_JOB_SITES } from './default-job-sites.js';
import { DEFAULT_FETCH_EVERY_MINUTES, toFetchEveryMinutes } from './fetch-interval.js';
import { DEFAULT_MERGED_PROMPT } from './default-merged-prompt.js';
import { DEFAULT_MAX_AGE_DAYS } from './job-site-catalog.js';
import { DEFAULT_PRESCREEN_PROMPT } from './prescreen-prompt.js';
import { toSearchMatch } from './search-match.js';
import { MULTILINE_KEYS } from './settings-schema.js';
import type { SettingKey, Settings } from './settings-schema.js';
export type { SettingKey, Settings };
import { DEFAULT_PAID_MODEL, PAID_MODEL_NOTE } from './tested-models.js';
import { WORK_TYPES } from './work-types.js';
import type { WorkType } from './work-types.js';

/** Every setting once: its key in settings.jsonc and in a fetch run's environment, its default,
 *  the file's note, and how its text is read. The parser, the seeded file and the view derive from it. */
export interface SettingSpec<K extends SettingKey> {
  env: string;
  default: Settings[K];
  note: string;
  /** What an unset or blank value reads as when that depends on other settings. */
  unsetFrom?: (values: Settings) => Settings[K];
  /** A blank string means the default: a form field left empty dials nothing. */
  blankIsDefault?: boolean;
  /** Reads the text itself, for a value whose rule is not its type's. */
  parse?: (raw: string) => Settings[K];
  /** The lowest number kept; anything under reads as it. */
  min?: number;
}

const lowercased = (raw: string): string[] => splitList(raw).map((s) => s.toLowerCase());
// One entry a line, as the file and a fetch run join them, so "Alation, Inc." stays one entry;
// a shell's one-line value is still a comma list.
const readLineEntries = (raw: string): string[] =>
  raw.includes('\n')
    ? raw
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    : splitList(raw);
// One entry a line, as the file and a fetch run join them. A shell's comma list still splits, up
// to a `re:` entry, which runs to the line's end: its quantifiers hold commas and its \D is not \d.
const readUrlEntries = (raw: string): string[] =>
  raw.split('\n').flatMap((line) => {
    const regexTail = /^(?:(.*?),)?\s*(re:.*)$/i.exec(line);
    if (!regexTail) return lowercased(line);
    return [...lowercased(regexTail[1] ?? ''), regexTail[2].trim()];
  });
// A startup may post a job on its blog or a dated news page, so a host or path naming hiring
// anywhere, in the languages the boards use, is still fetched.
const UNLESS_HIRING = String.raw`^(?!.*(hir|job|career|karriere|vacanc|vacatur|stellen|empleo|emploi|trabajo|vaga|lavoro|position|opening|recruit|recrut|apply|join|team|role|talent|engineer|developer|entwickl))`;
const isWorkType = (s: string): s is WorkType => (WORK_TYPES as readonly string[]).includes(s);

export const SETTINGS: { [K in SettingKey]: SettingSpec<K> } = {
  maxAgeDays: {
    env: 'MAX_AGE_DAYS',
    default: DEFAULT_MAX_AGE_DAYS,
    note: 'Ignore postings older than this many days. 0 = no limit.',
  },
  workTypes: {
    env: 'WORK_TYPES',
    default: ['remote'],
    note: 'remote, hybrid, on-site. Empty accepts any.',
    parse: (raw) => lowercased(raw).filter(isWorkType),
  },
  keywords: {
    env: 'KEYWORDS',
    default: ['react.js', 'react', 'next.js', 'frontend', 'typescript'],
    note: 'A posting must hold MIN_KEYWORDS of these.',
  },
  minKeywords: {
    env: 'MIN_KEYWORDS',
    default: 1,
    note: 'Distinct keywords the title and page must hold together. Spellings of one count once (React, react.js); past the list, all of them. 0 lets any posting through.',
  },
  googleSearchKeywords: {
    env: 'GOOGLE_SEARCH_KEYWORDS',
    default: ['Frontend', 'Fullstack'],
    note: 'Job titles to search for, combined as GOOGLE_SEARCH_MATCH says.',
  },
  googleSearchMatch: {
    env: 'GOOGLE_SEARCH_MATCH',
    default: 'any',
    note: '"any": a result\'s title holds one of the titles, and so must an ATS title. "all": it holds every one of them, and so must an ATS title.',
    parse: toSearchMatch,
  },
  googleExcludedCompanies: {
    env: 'GOOGLE_EXCLUDED_COMPANIES',
    // Jobgether is a junk board, excluded for everyone.
    default: ['Jobgether'],
    note: "Names that fill Google's result pages with postings BLACKLISTED_COMPANIES drops anyway; each is excluded from the sweep's queries. Google reads at most 32 words per query, so the blacklist cannot go in whole.",
  },
  stopWords: {
    env: 'STOP_WORDS',
    default: ['Angular'],
    note: 'Rejects a title holding one as a whole word: "Java" also rejects "Java/Kotlin", not "JavaScript".',
  },
  areas: {
    env: 'AREAS',
    default: DEFAULT_AREAS,
    note: 'What the model sorts a posting into, a "label: what belongs to it" line each, tried in order; a posting fitting none is other. // starts a note.',
  },
  relevantAreas: {
    env: 'RELEVANT_AREAS',
    default: [...DEFAULT_RELEVANT_AREAS],
    note: 'The areas a posting must fall into. Empty turns the relevance gate off.',
  },
  minRelevantShare: {
    env: 'MIN_RELEVANT_SHARE',
    default: 50,
    note: 'Of the 100 points the model splits across the areas by duties, how many the relevant areas must hold together. 0 disables.',
  },
  blacklistedCompanies: {
    env: 'BLACKLISTED_COMPANIES',
    default: ['Jobgether'],
    note: 'Dropped before dedup. Word-boundary, case-insensitive.',
    parse: readLineEntries,
  },
  blacklistedUrls: {
    env: 'BLACKLISTED_URLS',
    // None of these hosts gave a passed or geo job in the store on 2026-10-18 (experienceleague
    // alone drew 308 isJob=false drops); linkedin.com/posts stays off, a hiring post there passed.
    default: [
      'instagram.com',
      'tiktok.com',
      'facebook.com',
      'youtube.com',
      'x.com',
      'twitter.com',
      'threads.net',
      'pinterest.com',
      'reddit.com',
      'medium.com',
      'substack.com',
      'dev.to',
      'experienceleague.adobe.com',
      // Short links are their own domains: youtu.be links reached the fetch on 2026-10-18.
      'youtu.be',
      'fb.watch',
      'redd.it',
      'instagr.am',
      't.co',
      // 2026-10-20: 922 URLs in the store fall under these, none passed or geo. Not docs.*: a
      // startup's posting can be a Google Doc.
      'github.com',
      'npmjs.com',
      'stackoverflow.com',
      'wikipedia.org',
      'quora.com',
      'wordpress.org',
      '*/docs/*',
      '*/wp-content/*',
      'community.*',
      'arxiv.org',
      'daily.dev',
      'arena.ai',
      'apps.apple.com',
      'play.google.com',
      'google.com/maps',
      'linkedin.com/in',
      'linkedin.com/pulse',
      '*indeed.com/career/*',
      'ambitionbox.com/reviews',
      'ambitionbox.com/interviews',
      'ambitionbox.com/salaries',
      'naukri.com/*-overview-*',
      'interviewsense.org',
      'crunchbase.com',
      'trustpilot.com',
      'g2.com',
      'discord.com',
      'discord.gg',
      // Contact, invite and channel links; a message (t.me/<channel>/<id>) is a posting the telegram handler lists.
      String.raw`re:^t\.me/(?![a-z]\w{4,31}/\d+$)`,
      'whatsapp.com',
      'wa.me',
      'linktr.ee',
      'bsky.app',
      // 2026-10-21: dated permalinks, blog and news sections and blog hosts held 119 of the
      // store's not-a-job drops (109 that week) and no passed or geo job.
      `re:${UNLESS_HIRING}${String.raw`.*/(19|20)\d\d/[01]\d/`}`,
      `re:${UNLESS_HIRING}.*/(blogs?|news|tag|category|author)/`,
      `re:${UNLESS_HIRING}${String.raw`blog\.`}`,
      // 2026-10-23: docs, help, support, forum and answers hosts held 191 URLs and no job;
      // docs.google.com stays, its forms and docs include application forms.
      `re:${UNLESS_HIRING}${String.raw`(docs\.(?!google\.)|(help|support|forum|answers)\.)`}`,
    ],
    note: 'Links never fetched. A host covers its subdomains; a path narrows it, e.g. linkedin.com/posts; * stands for any text, e.g. */wp-content/uploads/*; re: starts a regular expression searched in host and path, e.g. re:/20\\d\\d/[01]\\d/; in a shell list it goes last.',
    parse: readUrlEntries,
  },
  allowedLanguages: {
    env: 'ALLOWED_LANGUAGES',
    default: ['English'],
    note: 'Full names, e.g. English. Empty disables the check.',
  },
  allowedLocations: {
    env: 'ALLOWED_LOCATIONS',
    default: [],
    note: 'Where you can work from: hybrid/on-site must name one.',
    parse: lowercased,
  },
  excludedLocations: {
    env: 'EXCLUDED_LOCATIONS',
    default: [],
    note: 'Matched against the location the classifier detected.',
    parse: (raw) => readLineEntries(raw).map((s) => s.toLowerCase()),
  },
  minMonthlySalaryUsd: {
    env: 'MIN_MONTHLY_SALARY_USD',
    default: 0,
    note: 'Monthly USD floor. A posting stating no pay is kept. 0 disables.',
  },
  remoteScopeMinLocations: {
    env: 'REMOTE_SCOPE_MIN_LOCATIONS',
    default: 3,
    note: 'Regions a limited posting must name to count as cross-border.',
  },
  ghostAsDropped: {
    env: 'GHOST_AS_DROPPED',
    default: false,
    note: 'Show likely ghost jobs as dropped and never notify them. Nothing stored changes.',
  },
  mergedPrompt: {
    env: 'MERGED_PROMPT',
    default: DEFAULT_MERGED_PROMPT,
    note: 'One prompt per job answering every gate. Blank turns the model gates off. Bench an edit: pnpm --filter @postingwatch/llm-bench eval:merged.',
  },
  humanInput: {
    env: 'HUMAN_INPUT',
    default: false,
    note: 'Bezier mouse moves and real key events. Costs 1-3s per page.',
  },
  jobSites: {
    env: 'JOB_SITES',
    default: DEFAULT_JOB_SITES,
    note: 'Listing pages the fetcher walks, one per line. A line starting with // is a comment it skips.',
  },
  openrouterApiKey: {
    env: 'OPENROUTER_API_KEY',
    default: '',
    note: 'Needed while MERGED_PROMPT is set; without it, postings wait in the queue.',
  },
  openrouterPaidModel: {
    env: 'OPENROUTER_PAID_MODEL',
    default: DEFAULT_PAID_MODEL,
    note: PAID_MODEL_NOTE,
    blankIsDefault: true,
  },
  prescreenModel: {
    env: 'PRESCREEN_MODEL',
    default: 'typesafe/jev-1.14',
    note: 'Decision model asked before the main model (OpenRouter Decisions API); a posting it is sure fails a gate is dropped without the main model. Empty turns it off.',
  },
  extractModel: {
    env: 'EXTRACT_MODEL',
    default: 'google/gemini-2.5-flash-lite',
    note: "Cheap model that names the job (title, company) on a careers page no board handler knows. Empty keeps the page's own names.",
  },
  prescreenPrompt: {
    env: 'PRESCREEN_PROMPT',
    default: DEFAULT_PRESCREEN_PROMPT,
    note: 'The five yes/no questions the pre-screen asks, one "# field" section each with YES:/NO: criteria lines. Blank uses the shipped wording. Bench an edit: pnpm --filter @postingwatch/llm-bench probe-prescreen.',
    blankIsDefault: true,
  },
  telegramEnabled: {
    env: 'TELEGRAM_ENABLED',
    default: false,
    note: 'Unset follows the credentials below.',
    // A config written before the toggle existed keeps notifying.
    unsetFrom: (s) => Boolean(s.telegramBotToken && s.telegramChatId),
  },
  telegramBotToken: { env: 'TELEGRAM_BOT_TOKEN', default: '', note: '' },
  telegramChatId: {
    env: 'TELEGRAM_CHAT_ID',
    default: '',
    note: 'Message the bot, then read the chat id at https://api.telegram.org/bot<TOKEN>/getUpdates.',
  },
  telegramStreamEntries: {
    env: 'TELEGRAM_STREAM_ENTRIES',
    default: false,
    note: 'Send each passing job as it passes, not one digest at the end.',
  },
  emailEnabled: {
    env: 'EMAIL_ENABLED',
    default: false,
    note: 'Unset follows NOTIFY_TO.',
    unsetFrom: (s) => Boolean(s.notifyTo),
  },
  notifyTo: { env: 'NOTIFY_TO', default: '', note: 'Digest recipient. Blank disables email.' },
  notifyFrom: { env: 'NOTIFY_FROM', default: 'PostingWatch <noreply@localhost>', note: '' },
  smtpHost: { env: 'SMTP_HOST', default: 'smtp.gmail.com', note: '' },
  smtpPort: { env: 'SMTP_PORT', default: 587, note: '' },
  smtpSecure: {
    env: 'SMTP_SECURE',
    default: false,
    note: 'TLS on connect (port 465). STARTTLS on 587 stays false.',
  },
  smtpUser: { env: 'SMTP_USER', default: '', note: '' },
  smtpPass: {
    env: 'SMTP_PASS',
    default: '',
    note: 'For Gmail, an App Password: https://myaccount.google.com/apppasswords',
  },

  scrapeWorkers: {
    env: 'SCRAPE_WORKERS',
    default: 3,
    note: 'Sites a fetch run walks at the same time.',
  },
  fetchWorkers: {
    env: 'FETCH_WORKERS',
    default: 3,
    note: 'Browser tabs reading detail pages at the same time, per site.',
  },
  maxDetailFetches: {
    env: 'MAX_DETAIL_FETCHES',
    // A LinkedIn guest search lists up to 160, and a new search found 123 unseen past a cap of 50.
    default: 160,
    note: 'Detail pages read per site per run, newest listed first.',
  },
  maxExtractChars: {
    env: 'MAX_EXTRACT_CHARS',
    default: 60_000,
    note: 'Page text the fetcher keeps, for the keyword checks; wider than what the model reads.',
  },
  seenTtlDays: {
    env: 'SEEN_TTL_DAYS',
    default: 90,
    note: 'Every URL seen is kept so a posting is never read or sent twice. One no board has listed for this many days is forgotten, its job with it once no URL is left, and is read as new if it comes back. 0 = ten times MAX_AGE_DAYS.',
    min: 0,
  },
  atsBoardsPerRun: {
    env: 'ATS_BOARDS_PER_RUN',
    // Only SmartRecruiters publishes a limit, and its pool paces that: a cap here bounds
    // transfer, not anyone's quota.
    default: 0,
    note: 'ATS boards polled per run, least recently read first. 0 = every board.',
    min: 0,
  },
  atsBoardConcurrency: {
    env: 'ATS_BOARD_CONCURRENCY',
    default: 6,
    note: 'Requests in flight per ATS provider, for the ones publishing no limit.',
    min: 1,
  },
  atsBoardMaxMisses: {
    env: 'ATS_BOARD_MAX_MISSES',
    default: 5,
    note: 'Consecutive 404s before a board leaves the rotation; a network error never counts.',
    min: 1,
  },
  browserPath: {
    env: 'BROWSER_PATH',
    default: '',
    note: 'A Chromium browser to launch in place of Brave. Blank looks for Brave.',
  },
  chromeUserDataDir: {
    env: 'CHROME_USER_DATA_DIR',
    default: '',
    note: 'The scraping browser profile. Blank is data/browser-profile; your own Brave profile reuses its logins (close it first).',
  },
  chromeCdpUrl: {
    env: 'CHROME_CDP_URL',
    default: 'http://localhost:9223',
    note: 'A browser already listening here is used as it is; unreachable, the sidecar launches one.',
    blankIsDefault: true,
  },
  windowClass: {
    env: 'WINDOW_CLASS',
    default: '',
    note: "One window class for every browser PostingWatch launches, for a compositor rule. Blank keeps each browser's own.",
  },
  browserContainer: {
    env: 'BROWSER_CONTAINER',
    default: 'off',
    note: 'off runs Brave on this desktop; nvidia, amd or intel runs it in a Podman container on that GPU, seen in a browser tab, and software in one without a GPU, as on macOS and Windows. A first start picks the container when Podman is installed.',
    parse: parseBrowserContainerMode,
  },
  searchCdpUrl: {
    env: 'SEARCH_CDP_URL',
    default: 'http://localhost:9224',
    note: "The Google sweep's browser, when one already listens here.",
    blankIsDefault: true,
  },
  searchLaunchPort: {
    env: 'SEARCH_LAUNCH_PORT',
    default: 9224,
    note: "The port the Google sweep's browser is launched on.",
  },
  searchUserDataDir: {
    env: 'SEARCH_USER_DATA_DIR',
    default: '',
    note: "The Google sweep's throwaway profile. Blank is data/google-profile.",
  },
  searchProfileCount: {
    env: 'SEARCH_PROFILE_COUNT',
    default: 7,
    note: 'Aged Google profiles to rotate between, <dir>-1 to -N. 1 = no rotation.',
    min: 1,
  },
  searchesPerProfile: {
    env: 'SEARCHES_PER_PROFILE',
    default: 5,
    note: 'Google result pages one profile loads before the sweep rotates, jittered down to 3. Needs a pool.',
    min: 1,
  },
  searchDiskCacheMb: {
    env: 'SEARCH_DISK_CACHE_MB',
    // The cache is the bulk of a profile, and the cookies are what keep its reputation.
    default: 200,
    note: "Disk cache cap per Google profile. 0 = Chromium's default.",
    min: 0,
  },
  searchMonitor: {
    env: 'SEARCH_MONITOR',
    default: '',
    note: "Where the Google sweep window opens: a name from `xrandr --listmonitors` (Identify monitors in the dashboard) or its index. Linux with an X server only; Hyprland places it by its own window rule; blank = don't pin.",
  },
  searchWindowPosition: {
    env: 'SEARCH_WINDOW_POSITION',
    default: '',
    note: '"x,y" for the pinned window, over SEARCH_MONITOR.',
  },
  searchWindowSize: {
    env: 'SEARCH_WINDOW_SIZE',
    default: '',
    note: '"w,h" for the pinned window. Blank fills the monitor.',
  },
  botBypassMode: {
    env: 'BOT_BYPASS_MODE',
    default: 'auto',
    note: 'A captcha: off marks the site blocked, auto lets the sidecar click it, manual fronts the tab and waits for you.',
    parse: parseBotBypassMode,
  },
  botManualTimeoutMs: {
    env: 'BOT_MANUAL_TIMEOUT_MS',
    default: 60_000,
    note: 'How long a run waits for you to solve a challenge.',
  },
  botSettleTimeoutMs: {
    env: 'BOT_SETTLE_TIMEOUT_MS',
    // Indeed re-flashes the challenge for a second pass before letting the real listing
    // through, so settling takes longer than the clear itself.
    default: 30_000,
    note: 'How long a cleared challenge may take to show the page.',
  },
  botFocusTab: {
    env: 'BOT_FOCUS_TAB',
    default: true,
    note: 'Front the challenged tab and raise its window. false for runs nobody watches.',
  },
  openrouterUrl: {
    env: 'OPENROUTER_URL',
    default: 'https://openrouter.ai/api',
    note: 'OpenRouter, or the base URL of any OpenAI-compatible API.',
    blankIsDefault: true,
  },
  llmTimeoutMs: {
    env: 'LLM_TIMEOUT_MS',
    // Headers and body. Node's fetch has no usable default, so this is all that stops a silent
    // provider wedging a classify worker.
    default: 120_000,
    note: 'A model call that has not answered in full by then fails.',
  },
  llmMaxPageChars: {
    env: 'LLM_MAX_PAGE_CHARS',
    default: 20_000,
    note: 'Page text sent to the model per call, URL line included; each one is billed.',
  },
  llmRetryMs: {
    env: 'LLM_RETRY_MS',
    default: 30_000,
    note: 'Wait before a posting the model gave no answer for is asked again.',
  },
  classifyWorkers: {
    env: 'CLASSIFY_WORKERS',
    // At 3, a run's postings waited minutes behind the model's calls, even those it never
    // reads (measured in ./CLAUDE.md).
    default: 5,
    note: 'Postings classified at the same time. Applies at the next start.',
    min: 1,
  },
  relevanceMinChars: {
    env: 'RELEVANCE_MIN_CHARS',
    // An unhydrated LinkedIn page is ~500 chars of chrome, too sparse to classify.
    default: 800,
    note: 'Page text under this is not shown to the model; the posting is kept and the other checks still apply.',
  },
  checkLanguageRequirements: {
    env: 'CHECK_LANGUAGE_REQUIREMENTS',
    default: true,
    note: 'Drop a posting that requires a language outside ALLOWED_LANGUAGES.',
  },
  languageDetectChars: {
    env: 'LANGUAGE_DETECT_CHARS',
    default: 2000,
    note: 'Page text fed to the language detector.',
  },
  languageMinChars: {
    env: 'LANGUAGE_MIN_CHARS',
    // A detector boundary, not a skip threshold: cld3 is accurate on dense CJK, franc is
    // synchronous, so no WASM in the common case.
    default: 1000,
    note: 'Shorter text goes to cld3, longer to franc.',
  },
  locationLlmFallback: {
    env: 'LOCATION_LLM_FALLBACK',
    default: true,
    note: 'Ask the model where a place the gazetteer cannot pin is, while EXCLUDED_LOCATIONS is set.',
  },
  simhashThreshold: {
    env: 'SIMHASH_THRESHOLD',
    // One vote per distinct word (simhash.ts). On the 2026-09-27 store, 99% of near-identical
    // copies sat within 16 bits and the closest two unrelated postings 25 bits apart.
    default: 16,
    note: 'Bits apart two postings may be and still count as one copy, 0 to 128.',
  },
  siteHealthZeroRuns: {
    env: 'SITE_HEALTH_ZERO_RUNS',
    // No healthy site reached 2 in the logs; raise it for a legitimately quiet board.
    default: 2,
    note: "Runs with no link in a row before the dashboard flags a site's handler.",
  },
  notifyDebounceMs: {
    env: 'NOTIFY_DEBOUNCE_MS',
    default: 60_000,
    note: 'Quiet period with nothing submitted or settling before the digest goes out.',
  },
  fetchActiveTtlMs: {
    env: 'FETCH_ACTIVE_TTL_MS',
    default: 15 * 60_000,
    note: 'How long a run that never reported its end holds the digest back.',
  },
  apiHost: {
    env: 'API_HOST',
    default: '127.0.0.1',
    note: 'Bind address. 0.0.0.0 lets a phone on the LAN in; the API has no auth. Applies at the next start.',
    blankIsDefault: true,
  },
  apiPort: {
    env: 'DASHBOARD_PORT',
    default: DEFAULT_API_PORT,
    note: 'The API port, which also serves the dashboard. Applies at the next start.',
  },
  fetcherApiUrl: {
    env: 'POSTINGWATCH_API_URL',
    default: '',
    note: 'Where the fetcher submits. Blank is the API these settings start, on loopback.',
  },
  dataDir: {
    env: 'DATA_DIR',
    default: '',
    note: 'Where the store, the logs and the browser profiles live. Blank is <repo>/data. Applies at the next start.',
  },
  portless: {
    env: 'PORTLESS',
    default: false,
    note: 'Also serve the dashboard at http://postingwatch.localhost:1355 through a portless proxy. Applies at the next start.',
  },
  fetchEveryMinutes: {
    env: 'FETCH_EVERY_MINUTES',
    default: DEFAULT_FETCH_EVERY_MINUTES,
    note: 'How often the API starts a fetch run while FETCH_SCHEDULE_ENABLED is on, in minutes from when it was switched on or the API started. A tick while a run is in flight is skipped. 15 to 1440: most runs take 7-15 min (measured 2026-10-20), so a shorter interval would mostly skip.',
    parse: (raw) => toFetchEveryMinutes(Number(raw)),
  },
  fetchScheduleEnabled: {
    env: 'FETCH_SCHEDULE_ENABLED',
    default: false,
    note: 'Whether FETCH_EVERY_MINUTES runs. The play/pause button beside Log in the dashboard sets it.',
  },
};

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

/** Each setting's key in settings.jsonc, and in the environment a fetch run is handed. */
export const ENV_KEYS: Record<SettingKey, string> = Object.fromEntries(
  SETTING_KEYS.map((key) => [key, SETTINGS[key].env]),
) as Record<SettingKey, string>;

const NOTE_BY_ENV: Record<string, string> = Object.fromEntries(
  SETTING_KEYS.map((key) => [SETTINGS[key].env, SETTINGS[key].note]),
);
export const noteFor = (envKey: string): string => NOTE_BY_ENV[envKey] ?? '';

const TRUE_WORDS = new Set(['1', 'true', 'yes', 'on']);
const FALSE_WORDS = new Set(['0', 'false', 'no', 'off']);

/** A list as a shell writes it, comma-separated; the MULTILINE_KEYS lists are one entry a line. */
export function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The environment form of a value: lists joined, everything else as text. */
export function toEnvValue(value: Settings[SettingKey], envKey: string): string {
  if (!Array.isArray(value)) return String(value);
  if (!MULTILINE_KEYS.has(envKey)) return value.join(',');
  const lines = value.join('\n');
  // One entry holding a comma has no newline to mark it as lines, and would read as a comma list.
  return lines.includes(',') && !lines.includes('\n') ? `${lines}\n` : lines;
}

function readByType<K extends SettingKey>(spec: SettingSpec<K>, raw: string): Settings[K] {
  const fallback = spec.default;
  if (typeof fallback === 'boolean') {
    const word = raw.toLowerCase();
    if (TRUE_WORDS.has(word)) return true as Settings[K];
    if (FALSE_WORDS.has(word)) return false as Settings[K];
    return fallback;
  }
  if (typeof fallback === 'number') {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(spec.min ?? -Infinity, n) as Settings[K];
  }
  if (Array.isArray(fallback)) return splitList(raw) as Settings[K];
  return raw as Settings[K];
}

/** One setting from its text; unset or blank is the default, bar the rules the spec names. */
export function readSetting<K extends SettingKey>(
  spec: SettingSpec<K>,
  raw: string | undefined,
): Settings[K] {
  if (raw === undefined) return spec.default;
  const text = raw.trim();
  // A list cleared in the form is saved blank, and blank must not bring the default list back.
  if (text === '' && Array.isArray(spec.default)) return [] as unknown as Settings[K];
  if (text === '' && (typeof spec.default !== 'string' || spec.blankIsDefault)) {
    return spec.default;
  }
  // A list's reader trims each entry itself, and the trailing newline toEnvValue may add is its marker.
  if (spec.parse) return spec.parse(Array.isArray(spec.default) ? raw : text);
  return readByType(spec, text);
}

/** Every setting as the environment holds it: paths and addresses as written, not resolved. */
export function readSettingsFromEnv(env: NodeJS.ProcessEnv): Settings {
  const values = {} as Settings;
  const deferred: SettingKey[] = [];
  for (const key of SETTING_KEYS) {
    const spec = SETTINGS[key] as SettingSpec<typeof key>;
    const raw = env[spec.env];
    if (spec.unsetFrom && (raw === undefined || raw.trim() === '')) deferred.push(key);
    else (values as Record<string, unknown>)[key] = readSetting(spec, raw);
  }
  for (const key of deferred) {
    const spec = SETTINGS[key] as SettingSpec<typeof key>;
    (values as Record<string, unknown>)[key] = spec.unsetFrom!(values);
  }
  return values;
}
