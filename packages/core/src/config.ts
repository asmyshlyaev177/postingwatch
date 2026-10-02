import { config as dotenvLoad } from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import type { ParseError } from 'jsonc-parser';
import { DEFAULT_API_PORT, getLocalApiUrl } from './api-address.js';
import { DEFAULT_JOB_SITES } from './default-job-sites.js';
import { envFile, repoRoot, resolveFromRoot, settingsFile } from './paths.js';
import { MULTILINE_KEYS } from './settings-schema.js';
import type { WorkType } from './types.js';

// Imported from here, a path comes with .env loaded.
export { envFile, repoRoot, resolveFromRoot, settingsFile };

const VALID_WORK_TYPES = new Set<string>(['remote', 'hybrid', 'on-site']);

const root = repoRoot;

// Taken before either file is read: an explicit VAR=x outranks both, which is
// what every test and scratch run relies on.
const shellEnv = new Set(Object.keys(process.env));

/** settings.jsonc as it stands; `parses` is false on a syntax error, when the values
 *  are jsonc-parser's best reading of it. */
function readSettingsFile(): { values: Record<string, unknown>; parses: boolean } {
  if (!fs.existsSync(settingsFile)) return { values: {}, parses: true };
  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(fs.readFileSync(settingsFile, 'utf8'), errors, {
    allowTrailingComma: true,
  });
  const isObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  return {
    values: isObject ? (parsed as Record<string, unknown>) : {},
    parses: errors.length === 0,
  };
}

/** settings.jsonc outranks .env, so the file the dashboard owns is the one that
 *  decides. Values become env strings, leaving the parsing below untouched. */
function applySettingsFile(values: Record<string, unknown>): void {
  for (const key of keysFromSettingsFile) {
    if (key in values) continue;
    const fallback = envBeforeSettingsFile[key];
    if (fallback === undefined) delete process.env[key];
    else process.env[key] = fallback;
  }
  keysFromSettingsFile = new Set();
  for (const [key, value] of Object.entries(values)) {
    if (shellEnv.has(key) || value === null || value === undefined) continue;
    const separator = MULTILINE_KEYS.has(key) ? '\n' : ',';
    process.env[key] = Array.isArray(value) ? value.join(separator) : String(value);
    keysFromSettingsFile.add(key);
  }
}

/** Unset means "follow the credentials", so a config written before the toggle
 *  existed keeps notifying. */
const envFlag = (raw: string | undefined, fallback: boolean): boolean =>
  raw === undefined || raw.trim() === '' ? fallback : raw.trim().toLowerCase() !== 'false';

const BOT_BYPASS_MODES = ['off', 'auto', 'manual'] as const;
export type BotBypassMode = (typeof BOT_BYPASS_MODES)[number];

/** Unrecognised values fall back to the documented default rather than
 *  silently disabling captcha handling. */
export function parseBotBypassMode(raw: string | undefined): BotBypassMode {
  const mode = (raw ?? '').trim().toLowerCase();
  return BOT_BYPASS_MODES.find((m) => m === mode) ?? 'manual';
}

function buildConfig() {
  const _ollamaModel = process.env.OLLAMA_MODEL ?? 'gemma3-UNCENSORED:4b';
  const _apiHost = process.env.API_HOST ?? '127.0.0.1';
  const _apiPort = Number(process.env.DASHBOARD_PORT ?? DEFAULT_API_PORT);

  // SEARCH_PROFILE_COUNT>1 spreads Google query volume over a pool of aged
  // profiles so no single one looks like a metronome.
  const _searchProfileBase = process.env.SEARCH_USER_DATA_DIR
    ? resolveFromRoot(process.env.SEARCH_USER_DATA_DIR)
    : path.resolve(root, 'data', 'google-profile');
  const _searchProfileCount = Math.max(1, Number(process.env.SEARCH_PROFILE_COUNT ?? 1));
  const _searchProfileDirs =
    _searchProfileCount <= 1
      ? [_searchProfileBase]
      : Array.from({ length: _searchProfileCount }, (_, i) => `${_searchProfileBase}-${i + 1}`);

  return {
    chromeCdpUrl: process.env.CHROME_CDP_URL ?? 'http://localhost:9223',
    /** The browser binary to launch in place of Brave; '' looks for Brave. */
    browserPath: process.env.BROWSER_PATH ? resolveFromRoot(process.env.BROWSER_PATH) : '',
    /** A jobbot-owned profile, so it can always bind --remote-debugging-port.
     *  Point at your real Brave profile to reuse its cookies (close it first). */
    chromeUserDataDir: process.env.CHROME_USER_DATA_DIR
      ? resolveFromRoot(process.env.CHROME_USER_DATA_DIR)
      : path.resolve(root, 'data', 'browser-profile'),
    /** One window class for every browser jobbot launches, in place of jobbot-browser and
     *  jobbot-search, so one compositor rule places them all; '' keeps each browser's own. */
    windowClass: process.env.WINDOW_CLASS ?? '',

    /** Google queries only: an automated search can flag the ACCOUNT, not just
     *  the IP, so they never run on your login. Sign a throwaway account in once. */
    searchCdpUrl: process.env.SEARCH_CDP_URL ?? 'http://localhost:9224',
    searchLaunchPort: Number(process.env.SEARCH_LAUNCH_PORT ?? 9224),
    searchUserDataDir: _searchProfileBase,
    /** Aged profiles to rotate between, one random pick per run. Single entry
     *  (default) = no rotation. Google only. */
    searchProfileDirs: _searchProfileDirs,
    /** Google queries per profile before the sweep rotates mid-run, jittered
     *  within [3, this] so it is no fixed cadence. Needs SEARCH_PROFILE_COUNT>1. */
    searchesPerProfile: Math.max(1, Number(process.env.SEARCHES_PER_PROFILE ?? 5)),
    /** --disk-cache-size cap (MB): cache is the bulk of a profile, and cookies
     *  are kept for reputation. 0 = Chromium default; relaunch trims an old one. */
    searchDiskCacheMb: Math.max(0, Number(process.env.SEARCH_DISK_CACHE_MB ?? 200)),
    /** Connector ("HDMI-A-1") or `xrandr --listmonitors` index; '' = don't pin.
     *  Forces XWayland: native Wayland forbids an app setting its own position. */
    searchMonitor: process.env.SEARCH_MONITOR ?? '',
    /** "x,y" override, takes precedence over searchMonitor. */
    searchWindowPosition: process.env.SEARCH_WINDOW_POSITION ?? '',
    /** "w,h" for the pinned window. Empty = fill the target monitor. */
    searchWindowSize: process.env.SEARCH_WINDOW_SIZE ?? '',

    /** Keywords for the Google ATS sweep. A multi-entry list is quoted and OR'd:
     *  `Frontend,Fullstack` becomes `("Frontend" OR "Fullstack")`. */
    googleSearchKeywords: (process.env.GOOGLE_SEARCH_KEYWORDS ?? 'Frontend,Fullstack')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    /** The e2e suite points the sweep at its fixture search page and wall. */
    googleSearchUrl: process.env.GOOGLE_SEARCH_URL ?? 'https://www.google.com/search',

    /**
     * Bezier-curve mouse moves, real CDP key events, wheel-burst scrolling and
     * the stealth shim. Costs ~1–3 s per page in input delays.
     */
    humanInput: (process.env.HUMAN_INPUT ?? 'false').toLowerCase() !== 'false',

    /** The listing pages the fetcher walks, a line each; blank and `//` lines are skipped. */
    jobSites: process.env.JOB_SITES ?? DEFAULT_JOB_SITES,

    //   off    - ignore; site marked failed via the botBlocked path.
    //   manual - focus the tab (raising the window), notify, poll (default).
    botBypass: {
      mode: parseBotBypassMode(process.env.BOT_BYPASS_MODE),
      manualTimeoutMs: Number(process.env.BOT_MANUAL_TIMEOUT_MS ?? 60_000),
      // Indeed re-flashes the challenge for a second pass before letting the
      // real listing through, so settling takes longer than the clear itself.
      settleTimeoutMs: Number(process.env.BOT_SETTLE_TIMEOUT_MS ?? 30_000),
      // Off for runs nobody watches, the e2e suite's: fronting a challenged tab
      // takes the keyboard from whoever is at the machine.
      focusTab: envFlag(process.env.BOT_FOCUS_TAB, true),
    },

    /**
     * Shared `llm-queue serve`: jobbot and li-slop-filter share ONE serialized
     * queue against ONE model, rather than forcing an unload/reload each turn.
     */
    llmqUrl: process.env.LLMQ_URL ?? 'http://localhost:11500',

    /**
     * Any OpenAI-compatible provider. `paidModel` + `apiKey` make this the
     * PRIMARY route; blank `paidModel` restores local → free rotation → hard-fail.
     */
    openrouter: {
      /** Bare base (gets `/v1/chat/completions` appended) or a full endpoint. */
      url: process.env.OPENROUTER_URL ?? 'https://openrouter.ai/api',
      /** Blank → no OpenRouter at all, so a local-down run hard-fails. */
      apiKey: process.env.OPENROUTER_API_KEY ?? '',
      /** Explicit FREE model id. Blank + a key set → free models are fetched from
       *  `/v1/models` and rotated through on repeated failures. */
      model: process.env.OPENROUTER_MODEL ?? '',
      /** One merged prompt per job instead of six gate calls, and no per-min cap.
       *  Credit exhaustion notifies the desktop and demotes to local llm-queue. */
      paidModel: process.env.OPENROUTER_PAID_MODEL ?? 'google/gemini-3.1-flash-lite',
      /** Waits out a rate-limit window before failing open. The free per-minute
       *  cap resets within ~60s; the per-DAY cap fails open immediately. */
      rateLimitWaitMs: Number(process.env.OPENROUTER_RATE_LIMIT_WAIT_MS ?? 70_000),
    },

    ollama: {
      url: process.env.OLLAMA_URL ?? 'http://localhost:11434',
      model: _ollamaModel,
      numCtx: Number(process.env.OLLAMA_NUM_CTX ?? 8192),
      /** Wider than maxPageChars so keyword checks cover more of the page. */
      maxExtractChars: Number(process.env.MAX_EXTRACT_CHARS ?? 60_000),
      /** Page text per LLM request (~4 chars/token, leaving room for output). */
      maxPageChars: Number(process.env.OLLAMA_MAX_PAGE_CHARS ?? 20_000),
      /** Headers AND body, every endpoint. Node's fetch has no usable default,
       *  so this is all that stops a silent provider wedging a scrape worker. */
      timeoutMs: Number(process.env.OLLAMA_TIMEOUT_MS ?? 120_000),
    },

    /** Ignore entries posted more than this many days ago (0 = no limit). */
    maxAgeDays: Number(process.env.MAX_AGE_DAYS ?? 7),

    /** Forget URLs not listed for this many days. Defaults to MAX_AGE_DAYS × 10. */
    seenTtlDays: Number(process.env.SEEN_TTL_DAYS ?? Number(process.env.MAX_AGE_DAYS ?? 7) * 10),

    /** Vendor JSON (src/ats/). Boards are mined from ATS URLs other sites yield,
     *  so the registry grows itself; a run reads the least-recently-polled slice. */
    ats: {
      /** 0 = every board each run. Only SmartRecruiters publishes a limit, and
       *  its pool paces that: a cap here bounds transfer, not anyone's quota. */
      boardsPerRun: Math.max(0, Number(process.env.ATS_BOARDS_PER_RUN ?? 0)),
      /** Per-provider, for the ones publishing no limit of their own. */
      concurrency: Math.max(1, Number(process.env.ATS_BOARD_CONCURRENCY ?? 6)),
      /** Consecutive 404/410s before a board is left out of the rotation. */
      maxMisses: Math.max(1, Number(process.env.ATS_BOARD_MAX_MISSES ?? 5)),
    },

    /** Max detail pages to fetch per site per fetch, newest listed first. */
    maxDetailFetches: Number(process.env.MAX_DETAIL_FETCHES ?? 50),

    telegram: {
      enabled: envFlag(
        process.env.TELEGRAM_ENABLED,
        Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
      ),
      botToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
      chatId: process.env.TELEGRAM_CHAT_ID ?? '',
      /** Overridable so a test can point the sender at a local stand-in. */
      apiBase: (process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org').replace(/\/$/, ''),
      /** Send each passing job immediately instead of one batch at the end. */
      streamEntries: (process.env.TELEGRAM_STREAM_ENTRIES ?? 'false').toLowerCase() !== 'false',
    },

    smtp: {
      host: process.env.SMTP_HOST ?? 'smtp.gmail.com',
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE === 'true',
      user: process.env.SMTP_USER ?? '',
      pass: process.env.SMTP_PASS ?? '',
    },

    notify: {
      enabled: envFlag(process.env.EMAIL_ENABLED, Boolean(process.env.NOTIFY_TO)),
      to: process.env.NOTIFY_TO ?? '',
      from: process.env.NOTIFY_FROM ?? 'JobBot <noreply@localhost>',
    },

    dataDir: process.env.DATA_DIR
      ? resolveFromRoot(process.env.DATA_DIR)
      : path.resolve(root, 'data'),

    /** The classifier API. The fetcher and the browser extension submit to it;
     *  the dashboard reads from it. */
    api: {
      host: _apiHost,
      port: _apiPort,
      /** Where the fetcher submits: the API these same settings start, unless set apart. */
      url: process.env.JOBBOT_API_URL ?? getLocalApiUrl(_apiHost, _apiPort),
    },

    /** Quiet period — no submission, no job settling, no fetch in flight — before
     *  the batch notification goes out, so a session's jobs arrive as one digest. */
    notifyDebounceMs: Number(process.env.NOTIFY_DEBOUNCE_MS ?? 60_000),

    /** How long a declared fetch run holds the digest back without saying anything
     *  further. The backstop for a fetcher that dies before it reports its end. */
    fetchActiveTtlMs: Number(process.env.FETCH_ACTIVE_TTL_MS ?? 15 * 60_000),

    /** Jobs the API classifies concurrently. At 3, a run's postings waited minutes behind the
     *  model's calls, even those it never reads (measured in ./CLAUDE.md). */
    classifyWorkers: Math.max(1, Number(process.env.CLASSIFY_WORKERS ?? 5)),
    /** The wait before a job the model gave no answer for is tried again. */
    llmRetryMs: Number(process.env.LLM_RETRY_MS ?? 30_000),

    /** Injected into every prompt; a posting must hold `minKeywords` of them. */
    keywords: (process.env.KEYWORDS ?? 'react.js,react,next.js,frontend,typescript')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    /** Distinct keywords a posting's title and page must hold together; 0 lets any through. */
    minKeywords: Number(process.env.MIN_KEYWORDS ?? 1),

    /**
     * Rejects a TITLE holding one as a whole word (tests/stop-word.test.ts): "Java"
     * also rejects "Java/Kotlin", not "JavaScript". Descriptions mention unrelated stacks.
     */
    stopWords: (process.env.STOP_WORDS ?? 'Angular')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),

    /**
     * Dropped before dedup. Word-boundary, case- and whitespace-insensitive:
     * "Acme Corp" also drops "Acme  Corp Inc", not "Acmecorp".
     */
    blacklistedCompanies: (process.env.BLACKLISTED_COMPANIES ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),

    /** Full names, e.g. "English,Russian". Empty disables the check. */
    allowedLanguages: (process.env.ALLOWED_LANGUAGES ?? 'English')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),

    /** LLM gate dropping jobs that require a language not in allowedLanguages. */
    checkLanguageRequirements: process.env.CHECK_LANGUAGE_REQUIREMENTS === 'true',

    /** Page text fed to the language detector (title + lead body). */
    languageDetectChars: Number(process.env.LANGUAGE_DETECT_CHARS ?? 2000),

    /**
     * Detector boundary, not a skip threshold: shorter goes to cld3 (accurate
     * on dense CJK), longer to franc (synchronous, so no WASM in the common case).
     */
    languageMinChars: Number(process.env.LANGUAGE_MIN_CHARS ?? 1000),

    /**
     * An unhydrated LinkedIn page is ~500 chars of chrome, too sparse for the
     * small model. Page text below this is kept unread and the other filters
     * still apply; a parsed description is always asked, whatever its length.
     */
    relevanceMinChars: Number(process.env.RELEVANCE_MIN_CHARS ?? 800),

    /** Must answer {"isJob": bool}. Empty skips the check. */
    jobPrompt: process.env.JOB_PROMPT ?? '',

    /**
     * Must answer {"isRemote", "hiringScope", "locations"}; src/remote-scope.ts
     * scores that into a drop, a withheld "geo" job, or a pass.
     */
    isRemotePrompt: process.env.IS_REMOTE_PROMPT ?? '',
    /**
     * One prompt per job answering every gate (src/merged-prompt.ts). Supports
     * {{langs}} / {{minMonthly}} / {{minAnnual}} / {{minHourly}}; blank = local.
     */
    mergedPrompt: process.env.MERGED_PROMPT ?? '',

    /**
     * Distinct regions a limited posting needs to count as cross-border ("EU /
     * LatAm / US" = 3). Fewer is held back unless one is in ALLOWED_LOCATIONS.
     */
    remoteScopeMinLocations: Number(process.env.REMOTE_SCOPE_MIN_LOCATIONS ?? 3),

    /** A likely ghost that passed or was held for geography reads as dropped, so it
     *  is never notified. Read at query time: the stored status never changes. */
    ghostAsDropped: envFlag(process.env.GHOST_AS_DROPPED, false),

    /** Must answer {"requiresGovEligibility": bool}. Empty skips the check. */
    eligibilityPrompt: process.env.ELIGIBILITY_PROMPT ?? '',

    /** Must answer {"isRelevant": bool}. Empty skips the check. */
    relevancePrompt: process.env.RELEVANCE_PROMPT ?? '',

    /**
     * MONTHLY USD floor (annual ÷ 12, hourly × ~173 first). Only drops a stated
     * pay clearly below it; a posting with no salary is always kept. 0 disables.
     */
    minMonthlySalaryUsd: Number(process.env.MIN_MONTHLY_SALARY_USD ?? 0),

    /** Word-boundary, case-insensitive match against the detected location. */
    excludedLocations: (process.env.EXCLUDED_LOCATIONS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),

    /**
     * Ask the LLM to resolve a location string the offline gazetteer couldn't pin
     * to a country. No effect unless EXCLUDED_LOCATIONS is set.
     */
    locationLlmFallback: (process.env.LOCATION_LLM_FALLBACK ?? 'true').toLowerCase() !== 'false',

    /**
     * Hybrid/on-site only — remote jobs skip it, and an undetectable location is
     * kept. Case-insensitive substring match.
     */
    allowedLocations: (process.env.ALLOWED_LOCATIONS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),

    /** Sites scraped in parallel. */
    scrapeWorkers: Number(process.env.SCRAPE_WORKERS ?? 3),

    /** Browser tabs fetching detail pages in parallel, per site. */
    fetchWorkers: Number(process.env.FETCH_WORKERS ?? 3),

    /** remote | hybrid | on-site, comma-separated. Empty accepts any. */
    workTypes: (process.env.WORK_TYPES ?? 'remote')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is WorkType => VALID_WORK_TYPES.has(s)),

    // One vote per distinct word (simhash.ts). On the 2026-09-27 store, 99% of near-identical
    // copies sat within 16 bits and the closest two unrelated postings 25 bits apart.
    simhashTreshold: Number.parseInt(String(process.env.SIMHASH_THRESHOLD || 16)),

    // Consecutive zero-link runs before the dashboard flags a handler broken. No
    // healthy site reached 2 in the logs; raise it for a legitimately quiet board.
    siteHealthZeroRuns: Number.parseInt(String(process.env.SITE_HEALTH_ZERO_RUNS || 2)),
  };
}

dotenvLoad({ path: envFile });
// What a key falls back to once settings.jsonc stops holding it: the shell's value or .env's.
const envBeforeSettingsFile: NodeJS.ProcessEnv = { ...process.env };
let keysFromSettingsFile = new Set<string>();
// A file that does not parse at start still gives what it can; there is nothing better yet.
applySettingsFile(readSettingsFile().values);

export const config = buildConfig();

/** Re-read `process.env` into the object every module already holds, so a
 *  settings change lands without a restart. .env is never re-read (CLAUDE.md). */
export function rebuildConfig(): void {
  Object.assign(config, buildConfig());
}

/** settings.jsonc read again, so a hand edit counts without a restart. A key set in the shell
 *  keeps its value, and a file that does not parse is skipped: false then, the old values stay. */
export function reloadSettingsFile(): boolean {
  const { values, parses } = readSettingsFile();
  if (!parses) return false;
  applySettingsFile(values);
  rebuildConfig();
  return true;
}
