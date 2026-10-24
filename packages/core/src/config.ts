import path from 'node:path';
import { getLocalApiUrl } from './api-address.js';
import { repoRoot, resolveFromRoot, settingsFile } from './paths.js';
import { parseBotBypassMode } from './bot-bypass-modes.js';
import type { BotBypassMode } from './bot-bypass-modes.js';
import type { BrowserContainerMode } from './browser-container-modes.js';
import { readSettingsFile } from './settings-file.js';
import { readSettingsFromEnv, toEnvValue } from './settings-registry.js';
import type { Settings } from './settings-registry.js';

// Imported from here, a path comes with settings.jsonc applied.
export { repoRoot, resolveFromRoot, settingsFile, parseBotBypassMode };
export type { BotBypassMode };

const root = repoRoot;

// Taken before the file is read: an explicit VAR=x outranks it, which is
// what every test and scratch run relies on.
const shellEnv = new Set(Object.keys(process.env));

/** A key set in the shell outranks the file; the rest of it becomes env strings,
 *  leaving the parsing below untouched. */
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
    // The file's arrays join as a save joins them, or one entry holding a comma reads as two.
    process.env[key] = Array.isArray(value) ? toEnvValue(value as string[], key) : String(value);
    keysFromSettingsFile.add(key);
  }
}

/** A path setting resolved against the repo root, or the default under data/ when blank. */
const pathUnderRoot = (written: string, fallback: string): string =>
  written ? resolveFromRoot(written) : path.resolve(root, 'data', fallback);

const containerProfileRoot = path.resolve(root, 'data', 'container-profiles');

/** The container's Brave cannot read cookies the host keyring encrypted, and its version may
 *  upgrade a profile the host still opens, so each profile gets a twin of the same name there. */
const getProfileDir = (mode: BrowserContainerMode, hostDir: string): string =>
  mode === 'off' ? hostDir : path.join(containerProfileRoot, path.basename(hostDir));

function buildConfig() {
  const s: Settings = readSettingsFromEnv(process.env);
  const profileDir = (hostDir: string) => getProfileDir(s.browserContainer, hostDir);

  // SEARCH_PROFILE_COUNT>1 spreads Google query volume over a pool of aged
  // profiles so no single one looks like a metronome.
  const _searchProfileBase = pathUnderRoot(s.searchUserDataDir, 'google-profile');
  const _searchProfileDirs =
    s.searchProfileCount <= 1
      ? [_searchProfileBase]
      : Array.from({ length: s.searchProfileCount }, (_, i) => `${_searchProfileBase}-${i + 1}`);

  return {
    chromeCdpUrl: s.chromeCdpUrl,
    /** The browser binary to launch in place of Brave; '' looks for Brave. */
    browserPath: s.browserPath ? resolveFromRoot(s.browserPath) : '',
    /** A postingwatch-owned profile, so it can always bind --remote-debugging-port.
     *  Point at your real Brave profile to reuse its cookies (close it first). */
    chromeUserDataDir: profileDir(pathUnderRoot(s.chromeUserDataDir, 'browser-profile')),
    /** One window class for every browser PostingWatch launches, in place of postingwatch-browser and
     *  postingwatch-search, so one compositor rule places them all; '' keeps each browser's own. */
    windowClass: s.windowClass,
    /** off, or the GPU the container's browsers render on (browser-container.ts). */
    browserContainer: s.browserContainer,
    /** Where the container's profiles persist on this machine. */
    containerProfileRoot,

    /** Google queries only: an automated search can flag the ACCOUNT, not just
     *  the IP, so they never run on your login. Sign a throwaway account in once. */
    searchCdpUrl: s.searchCdpUrl,
    searchLaunchPort: s.searchLaunchPort,
    searchUserDataDir: profileDir(_searchProfileBase),
    /** Aged profiles to rotate between, one random pick per run. Single entry
     *  (default) = no rotation. Google only. */
    searchProfileDirs: _searchProfileDirs.map(profileDir),
    /** Google queries per profile before the sweep rotates mid-run, jittered
     *  within [3, this] so it is no fixed cadence. Needs SEARCH_PROFILE_COUNT>1. */
    searchesPerProfile: s.searchesPerProfile,
    /** --disk-cache-size cap (MB). 0 = Chromium default; relaunch trims an old one. */
    searchDiskCacheMb: s.searchDiskCacheMb,
    /** Connector ("HDMI-A-1") or `xrandr --listmonitors` index; '' = don't pin.
     *  Forces XWayland: native Wayland forbids an app setting its own position. */
    searchMonitor: s.searchMonitor,
    /** "x,y" override, takes precedence over searchMonitor. */
    searchWindowPosition: s.searchWindowPosition,
    /** "w,h" for the pinned window. Empty = fill the target monitor. */
    searchWindowSize: s.searchWindowSize,

    /** The job titles every board is searched for, combined as googleSearchMatch says. */
    googleSearchKeywords: s.googleSearchKeywords,
    /** "any": one of the titles, `("Frontend" OR "Fullstack")` on Google. "all": every title,
     *  `"Senior" "Firmware"`, and an ATS title must hold them all. */
    googleSearchMatch: s.googleSearchMatch,
    /** Excluded from every sweep query (`-"Jobgether"`): Google reads 32 words, so not the whole blacklist. */
    googleExcludedCompanies: s.googleExcludedCompanies,
    /** The e2e suite points the sweep at its fixture search page and wall. */
    googleSearchUrl: process.env.GOOGLE_SEARCH_URL ?? 'https://www.google.com/search',
    /** Scales the sweep's human pauses; the e2e suite sets it low, nothing else sets it. */
    searchPaceScale: Number(process.env.SEARCH_PACE_SCALE ?? 1),

    /** Bezier-curve mouse moves, real CDP key events, wheel-burst scrolling and the stealth
     *  shim. Costs ~1–3 s per page in input delays. */
    humanInput: s.humanInput,

    /** The listing pages the fetcher walks, a line each; blank and `//` lines are skipped. */
    jobSites: s.jobSites,

    //   off    - ignore; site marked failed via the botBlocked path.
    //   manual - focus the tab (raising the window), notify, poll.
    botBypass: {
      mode: s.botBypassMode,
      manualTimeoutMs: s.botManualTimeoutMs,
      settleTimeoutMs: s.botSettleTimeoutMs,
      // Off for runs nobody watches, the e2e suite's: fronting a challenged tab
      // takes the keyboard from whoever is at the machine.
      focusTab: s.botFocusTab,
    },

    /** The model every gate asks: OpenRouter, or any OpenAI-compatible API at `url`. */
    openrouter: {
      /** Bare base (gets `/v1/chat/completions` appended) or a full endpoint. */
      url: s.openrouterUrl,
      /** Blank holds the queue while a gate needs the model. */
      apiKey: s.openrouterApiKey,
      paidModel: s.openrouterPaidModel,
      /** Asked first through the Decisions API; blank turns the pre-screen off. */
      prescreenModel: s.prescreenModel,
      /** Names the job on a page no board handler read; blank keeps the page's own names. */
      extractModel: s.extractModel,
    },

    llm: {
      /** Page text per model call, URL line included. */
      maxPageChars: s.llmMaxPageChars,
      /** Headers AND body: all that stops a silent provider wedging a classify worker. */
      timeoutMs: s.llmTimeoutMs,
    },

    /** Page text the fetcher extracts. Wider than what the model reads, so the
     *  keyword checks cover more of the page. */
    maxExtractChars: s.maxExtractChars,

    /** Ignore entries posted more than this many days ago (0 = no limit). */
    maxAgeDays: s.maxAgeDays,

    /** Forget URLs not listed for this many days; 0 means MAX_AGE_DAYS × 10 (urls.ts). */
    seenTtlDays: s.seenTtlDays,

    /** Vendor JSON (src/ats/). Boards are mined from ATS URLs other sites yield,
     *  so the registry grows itself; a run reads the least-recently-polled slice. */
    ats: {
      /** 0 = every board each run. */
      boardsPerRun: s.atsBoardsPerRun,
      /** Per-provider, for the ones publishing no limit of their own. */
      concurrency: s.atsBoardConcurrency,
      /** Consecutive 404/410s before a board is left out of the rotation. */
      maxMisses: s.atsBoardMaxMisses,
    },

    /** Max detail pages to fetch per site per fetch, newest listed first. */
    maxDetailFetches: s.maxDetailFetches,

    telegram: {
      enabled: s.telegramEnabled,
      botToken: s.telegramBotToken,
      chatId: s.telegramChatId,
      /** Overridable so a test can point the sender at a local stand-in. */
      apiBase: (process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org').replace(/\/$/, ''),
      /** Send each passing job immediately instead of one batch at the end. */
      streamEntries: s.telegramStreamEntries,
    },

    smtp: {
      host: s.smtpHost,
      port: s.smtpPort,
      secure: s.smtpSecure,
      user: s.smtpUser,
      pass: s.smtpPass,
    },

    notify: {
      enabled: s.emailEnabled,
      to: s.notifyTo,
      from: s.notifyFrom,
    },

    dataDir: s.dataDir ? resolveFromRoot(s.dataDir) : path.resolve(root, 'data'),

    /** The classifier API. The fetcher and the browser extension submit to it;
     *  the dashboard reads from it. */
    api: {
      host: s.apiHost,
      port: s.apiPort,
      /** Where the fetcher submits: the API these same settings start, unless set apart. */
      url: s.fetcherApiUrl || getLocalApiUrl(s.apiHost, s.apiPort),
    },
    /** `pnpm start` also serves the dashboard at postingwatch.localhost through a portless proxy. */
    portless: s.portless,

    /** The API's own fetch runs: the interval, and whether it is armed. */
    fetchSchedule: { everyMinutes: s.fetchEveryMinutes, enabled: s.fetchScheduleEnabled },

    /** Quiet period — no submission, no job settling, no fetch in flight — before
     *  the batch notification goes out, so a session's jobs arrive as one digest. */
    notifyDebounceMs: s.notifyDebounceMs,

    /** How long a declared fetch run holds the digest back without saying anything
     *  further. The backstop for a fetcher that dies before it reports its end. */
    fetchActiveTtlMs: s.fetchActiveTtlMs,

    /** Jobs the API classifies concurrently. */
    classifyWorkers: s.classifyWorkers,
    /** The wait before a job the model gave no answer for is tried again. */
    llmRetryMs: s.llmRetryMs,

    /** Injected into every prompt; a posting must hold `minKeywords` of them. */
    keywords: s.keywords,
    /** Distinct keywords a posting's title and page must hold together; 0 lets any through. */
    minKeywords: s.minKeywords,

    /** Rejects a TITLE holding one as a whole word (tests/stop-word.test.ts): "Java"
     *  also rejects "Java/Kotlin", not "JavaScript". Descriptions mention unrelated stacks. */
    stopWords: s.stopWords,

    /** The areas the model sorts a posting into, a `label: definition` line each (area-lines.ts). */
    areas: s.areas,
    /** The area labels the relevance gate keeps; empty turns it off. */
    relevantAreas: s.relevantAreas,
    /** Of the model's 100 duty-split points, how many the relevant areas must hold; 0 disables. */
    minRelevantShare: s.minRelevantShare,

    /** Dropped before dedup. Word-boundary, case- and whitespace-insensitive:
     *  "Acme Corp" also drops "Acme  Corp Inc", not "Acmecorp". */
    blacklistedCompanies: s.blacklistedCompanies,

    /** Links never claimed or fetched: a host covers its subdomains, a path narrows it. */
    blacklistedUrls: s.blacklistedUrls,

    /** Full names, e.g. "English,Russian". Empty disables the check. */
    allowedLanguages: s.allowedLanguages,

    /** LLM gate dropping jobs that require a language not in allowedLanguages. */
    checkLanguageRequirements: s.checkLanguageRequirements,

    /** Page text fed to the language detector (title + lead body). */
    languageDetectChars: s.languageDetectChars,

    /** Detector boundary, not a skip threshold: shorter goes to cld3, longer to franc. */
    languageMinChars: s.languageMinChars,

    /** Page text below this is kept unread and the other filters still apply; a
     *  parsed description is always asked, whatever its length. */
    relevanceMinChars: s.relevanceMinChars,

    /** One prompt per job answering every gate (src/merged-prompt.ts). Supports
     *  {{langs}} / {{minMonthly}} / {{minAnnual}} / {{minHourly}}; blank turns the model gates off. */
    mergedPrompt: s.mergedPrompt,

    /** The pre-screen's five questions as `# field` sections (src/prescreen-prompt.ts); same placeholders. */
    prescreenPrompt: s.prescreenPrompt,

    /** Distinct regions a limited posting needs to count as cross-border ("EU /
     *  LatAm / US" = 3). Fewer is held back unless one is in ALLOWED_LOCATIONS. */
    remoteScopeMinLocations: s.remoteScopeMinLocations,

    /** A likely ghost that passed or was held for geography reads as dropped, so it
     *  is never notified. Read at query time: the stored status never changes. */
    ghostAsDropped: s.ghostAsDropped,

    /** MONTHLY USD floor (annual ÷ 12, hourly × ~173 first). Only drops a stated
     *  pay clearly below it; a posting with no salary is always kept. 0 disables. */
    minMonthlySalaryUsd: s.minMonthlySalaryUsd,

    /** Word-boundary, case-insensitive match against the detected location. */
    excludedLocations: s.excludedLocations,

    /** Ask the LLM to resolve a location string the offline gazetteer couldn't pin
     *  to a country. No effect unless EXCLUDED_LOCATIONS is set. */
    locationLlmFallback: s.locationLlmFallback,

    /** Hybrid/on-site only — remote jobs skip it, and an undetectable location is
     *  kept. Case-insensitive substring match. */
    allowedLocations: s.allowedLocations,

    /** Sites scraped in parallel. */
    scrapeWorkers: s.scrapeWorkers,

    /** Browser tabs fetching detail pages in parallel, per site. */
    fetchWorkers: s.fetchWorkers,

    /** remote | hybrid | on-site. Empty accepts any. */
    workTypes: s.workTypes,

    simhashThreshold: s.simhashThreshold,

    /** Consecutive zero-link runs before the dashboard flags a handler broken. */
    siteHealthZeroRuns: s.siteHealthZeroRuns,
  };
}

// What a key falls back to once settings.jsonc stops holding it: the shell's value, or nothing.
const envBeforeSettingsFile: NodeJS.ProcessEnv = { ...process.env };
let keysFromSettingsFile = new Set<string>();
// A file that does not parse at start still gives what it can; there is nothing better yet.
applySettingsFile(readSettingsFile(settingsFile).values);

export const config = buildConfig();

/** Re-read `process.env` into the object every module already holds, so a
 *  settings change lands without a restart. */
export function rebuildConfig(): void {
  Object.assign(config, buildConfig());
}

/** settings.jsonc read again, so a hand edit counts without a restart. A key set in the shell
 *  keeps its value, and a file that does not parse is skipped: false then, the old values stay. */
export function reloadSettingsFile(): boolean {
  const { values, parses } = readSettingsFile(settingsFile);
  if (!parses) return false;
  applySettingsFile(values);
  rebuildConfig();
  return true;
}
