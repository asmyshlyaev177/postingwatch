/**
 * Each entry carries its `event` name, a `format()` for console and dashboard,
 * and a `log()` writing the record at the right level.
 *
 * One JSON object per line, so readers get fields back as data instead of
 * regexing a message apart; `format()` output is presentation only.
 *
 * Node callers call setLogEvent(logEvent) once at startup. The browser never
 * does and gets a silent no-op, which keeps this module safe to bundle.
 */

import type { Level } from './debug.js';
import type { JobNames } from './job-names.js';
import type { PrescreenAnswers, PrescreenField } from './prescreen.js';

// ── Logger wiring ─────────────────────────────────────────────────────────────

type LogEventFn = (
  event: string,
  fields: Record<string, unknown>,
  msg: string,
  level?: Level,
) => void;

let _logEvent: LogEventFn = () => {};
export function setLogEvent(fn: LogEventFn): void {
  _logEvent = fn;
}

// ── Entry builders ────────────────────────────────────────────────────────────

export interface LogEntry<TArgs> {
  event: string;
  format(args: TArgs): string;
  log(args: TArgs): void;
}

export interface LogEntryVoid {
  event: string;
  format(): string;
  log(): void;
}

/** A drop: `reason` is the dashboard-facing label the classifier stores. */
export interface DropEntry<TArgs> extends LogEntry<TArgs> {
  reason(args: TArgs): string;
}

/** Event with no fields. */
function entry0(event: string, format: () => string, level?: Level): LogEntryVoid {
  return { event, format, log: () => _logEvent(event, {}, format(), level) };
}

/** Event carrying `args` as its record fields. */
function entry<TArgs extends Record<string, unknown>>(
  event: string,
  format: (args: TArgs) => string,
  level?: Level,
): LogEntry<TArgs> {
  return { event, format, log: (args: TArgs) => _logEvent(event, args, format(args), level) };
}

const DROP_PREFIX = '[scraper]   drop';

/**
 * `reason` is the dashboard-facing label, dynamic when it embeds a value
 * (`stop-word=manager`); `detail` is console-only.
 */
function dropEntry<TArgs extends Record<string, unknown>>(
  event: string,
  reason: (args: TArgs) => string,
  detail?: (args: TArgs) => string,
  level?: Level,
): DropEntry<TArgs> {
  const format = (args: TArgs): string => {
    const extra = detail?.(args);
    return `${DROP_PREFIX}[${reason(args)}] ${args.url as string}${extra ? ` — ${extra}` : ''}`;
  };
  return {
    event,
    format,
    reason,
    log: (args: TArgs) => _logEvent(event, { ...args, reason: reason(args) }, format(args), level),
  };
}

/** Drop with a fixed reason and no extra detail — the common case. */
function simpleDrop(event: string, reason: string, level?: Level): DropEntry<{ url: string }> {
  return dropEntry(event, () => reason, undefined, level);
}

// ── Scheduler ────────────────────────────────────────────────────────────────

export const schedulerRunStarted = entry(
  'schedulerRunStarted',
  ({ runId, startTime }: { runId: string; startTime: string }) =>
    `\n[scheduler] Run ${runId} started at ${startTime}`,
);

export const schedulerDone = entry(
  'schedulerDone',
  ({ durationSecs }: { durationSecs: number }) => `[scheduler] Done in ${durationSecs}s\n`,
);

export const schedulerSiteError = entry(
  'schedulerSiteError',
  ({ siteName, error }: { siteName: string; error: string }) => `  ${siteName}: ${error}`,
  'warn',
);

export const atsSweep = entry(
  'atsSweep',
  ({
    polled,
    known,
    unchanged,
    failed,
    postings,
    matching,
  }: {
    polled: number;
    known: number;
    unchanged: number;
    failed: number;
    postings: number;
    matching: number;
  }) =>
    `[ats]   polled ${polled}/${known} boards (${unchanged} unchanged, ${failed} failed) → ` +
    `${postings} postings → ${matching} matching`,
);

/**
 * A vendor whose boards all answered but parsed to nothing: an API that changed
 * under us. Loud, because the sweep otherwise reports a healthy zero.
 */
export const atsProviderBroken = entry(
  'atsProviderBroken',
  ({ provider, boards }: { provider: string; boards: number }) =>
    `[ats]   ${provider}: ${boards} boards answered 200 and parsed to zero postings — ` +
    `its API shape has probably changed`,
  'error',
);

/** A posting's apply form as its vendor answered it; 0 questions is a form holding only the vendor's own fields. */
export const atsApplyFormRead = entry(
  'atsApplyFormRead',
  ({
    vendor,
    url,
    form,
    questions,
    ms,
  }: {
    vendor: string;
    url: string;
    form: string;
    questions: number;
    ms: number;
  }) =>
    `[ats]   ${vendor} apply form of ${url}: ${questions === 0 ? "none of the employer's own questions" : `${questions} questions`} (${ms} ms, ${form})`,
  'debug',
);

/** The posting is still classified, on its text alone. */
export const atsApplyFormFailed = entry(
  'atsApplyFormFailed',
  ({
    vendor,
    url,
    form,
    error,
    ms,
  }: {
    vendor: string;
    url: string;
    form: string;
    error: string;
    ms: number;
  }) => `[ats]   ${vendor} apply form of ${url} failed: ${error} (${ms} ms, ${form})`,
  'warn',
);

export const schedulerNoSiteConfigs = entry0(
  'schedulerNoSiteConfigs',
  () => '[scheduler] No boards to fetch.',
);

export const schedulerSitesWithErrors = entry0(
  'schedulerSitesWithErrors',
  () => '[scheduler] Sites with errors:',
  'warn',
);

// ── Queue (the API worker) ───────────────────────────────────────────────────

export const queueJobFailed = entry(
  'queueJobFailed',
  ({ url, error }: { url: string; error: string }) => `[queue] job failed ${url}: ${error}`,
  'error',
);

export const queueNoModelAnswer = entry(
  'queueNoModelAnswer',
  ({
    url,
    tries,
    maxTries,
    waitS,
    error,
  }: {
    url: string;
    tries: number;
    maxTries: number;
    waitS: number;
    error: string;
  }) =>
    `[queue] no answer from the model for ${url} — trying again in ${waitS} s (try ${tries} of ${maxTries}): ${error}`,
  'warn',
);

export const queueModelDown = entry(
  'queueModelDown',
  ({ jobs, error }: { jobs: number; error: string }) =>
    `[queue] no answer from the model for the last ${jobs === 1 ? 'job' : `${jobs} jobs`} — holding the queue until the next fetch run (last error: ${error})`,
  'error',
);

export const queueLlmUnavailable = entry(
  'queueLlmUnavailable',
  ({ error }: { error: string }) =>
    `[queue] no model set — jobs stay queued until one is: ${error}`,
  'warn',
);

export const digestSent = entry(
  'digestSent',
  ({ jobs }: { jobs: number }) => `[digest] notified ${jobs} job${jobs === 1 ? '' : 's'}`,
);

// ── Scraper — navigation ─────────────────────────────────────────────────────

export const scraperChecking = entry(
  'scraperChecking',
  ({ siteName, url }: { siteName: string; url: string }) =>
    `[scraper] Checking: ${siteName} (${url})`,
);

export const scraperLanded = entry(
  'scraperLanded',
  ({ currentUrl, chars, links }: { currentUrl: string; chars: number; links: number }) =>
    `[scraper] Landed: ${currentUrl} | ${chars} chars, ${links} links`,
);

export const scraperAuthWall = entry(
  'scraperAuthWall',
  ({ siteName, currentUrl, check }: { siteName: string; currentUrl: string; check?: string }) =>
    `[scraper] Auth wall on ${siteName} (${check ? `${check}, ` : ''}landed: ${currentUrl})`,
  'warn',
);

export const scraperSiteBotBlocked = entry(
  'scraperSiteBotBlocked',
  ({ siteName, currentUrl }: { siteName: string; currentUrl: string }) =>
    `[scraper] Bot/CAPTCHA challenge on ${siteName} (landed: ${currentUrl})`,
  'warn',
);

export const scraperSiteErrorPage = entry(
  'scraperSiteErrorPage',
  ({ siteName, currentUrl }: { siteName: string; currentUrl: string }) =>
    `[scraper] Error page on ${siteName} (landed: ${currentUrl})`,
  'warn',
);

export const scraperLinksStatusOnly = entry(
  'scraperLinksStatusOnly',
  ({ siteName, links, unseen }: { siteName: string; links: number; unseen: number }) =>
    `[scraper] ${siteName}: ${links} links → ${unseen} unseen (status-only)`,
);

export const scraperLinks = entry(
  'scraperLinks',
  ({
    siteName,
    links,
    jobLinks,
    unseen,
    fetching,
  }: {
    siteName: string;
    links: number;
    jobLinks: number;
    unseen: number;
    fetching: number;
  }) =>
    `[scraper] ${siteName}: ${links} links → ${jobLinks} job links → ${unseen} unseen → fetching ${fetching}`,
);

export interface SeenLink {
  url: string;
  source?: string;
}

/**
 * Candidate/seen/over-limit for one site, plus the raw links when nothing
 * matched. `seenKeyMap` names the dedup key a seen link matched, when known.
 */
export const scraperLinksDebug = {
  event: 'scraperLinksDebug',
  log: ({
    jobLinks,
    toFetch,
    unseenLinks,
    allLinks,
    seenKeyMap,
  }: {
    jobLinks: string[];
    toFetch: string[];
    unseenLinks: string[];
    allLinks: string[];
    seenKeyMap?: Map<string, string | null>;
  }): void => {
    const candidates: string[] = [];
    const seen: SeenLink[] = [];
    const overLimit: string[] = [];
    for (const url of jobLinks) {
      if (toFetch.includes(url)) candidates.push(url);
      else if (!unseenLinks.includes(url)) {
        seen.push({ url, ...(seenKeyMap?.get(url) ? { source: seenKeyMap.get(url)! } : {}) });
      } else overLimit.push(url);
    }
    const rejected = jobLinks.length === 0 ? allLinks : [];
    if (candidates.length + seen.length + overLimit.length + rejected.length === 0) return;
    _logEvent(
      'scraperLinksDebug',
      { candidates, seen, overLimit, rejected },
      `[scraper]   link triage: ${candidates.length} candidate, ${seen.length} seen, ` +
        `${overLimit.length} over-limit, ${rejected.length} rejected`,
      'debug',
    );
  },
};

export const scraperClassifying = entry(
  'scraperClassifying',
  ({
    url,
    title,
    company,
    source,
  }: {
    url: string;
    title: string;
    company?: string;
    source?: string;
  }) =>
    `[scraper]   Classifying: ${url} — "${title}"${company ? ` company="${company}"` : ''}${source ? ` source=${source}` : ''}`,
);

export const scraperAgeCheck = entry(
  'scraperAgeCheck',
  ({ url, posted, daysAgo }: { url: string; posted: string; daysAgo: number | null }) =>
    `[scraper]   age-check: ${url} posted="${posted}" → ${daysAgo === null ? 'no date' : `${daysAgo}d ago`} → keep`,
);

/**
 * One record per batch rather than a header line plus a line per entry: a reader would
 * otherwise count how many lines still belong to the block.
 */
export const scraperEntriesSubmitted = entry(
  'scraperEntriesSubmitted',
  ({ siteName, count }: { siteName: string; count: number }) =>
    `[scraper] ${siteName}: ${count} postings submitted to the API`,
);

export const scraperSiteError = entry(
  'scraperSiteError',
  ({ siteName, message }: { siteName: string; message: string }) =>
    `[scraper] Error on ${siteName}: ${message}`,
  'error',
);

export const scraperNoEnabledSites = entry0(
  'scraperNoEnabledSites',
  () => '[scraper] No enabled sites.',
);

// ── Scraper — parse warnings ──────────────────────────────────────────────────

/** A field the handler declares on every posting page of its board, missing from a loaded one. */
export const scraperWarnFieldNotParsed = entry(
  'scraperWarnFieldNotParsed',
  ({ handler, field, url }: { handler: string; field: string; url: string }) =>
    `[scraper]   warn[${field}-not-parsed] ${handler} ${url}`,
  'warn',
);

export const handlerDriftFlagged = entry(
  'handlerDriftFlagged',
  ({
    handler,
    field,
    missed,
    missedRuns,
    hitRate,
  }: {
    handler: string;
    field: string;
    missed: number;
    missedRuns: number;
    hitRate: number | null;
  }) =>
    `[health] markup drift: ${handler} ${field} missing on the last ${missed} pages over ${missedRuns} runs` +
    (hitRate === null ? '' : ` (found on ${Math.round(hitRate * 100)}% before)`),
  'warn',
);

export const handlerDriftCleared = entry(
  'handlerDriftCleared',
  ({ handler, field }: { handler: string; field: string }) =>
    `[health] markup drift cleared: ${handler} ${field} parsed again`,
);

export const scraperWarnNetworkIdleTimeout = entry(
  'scraperWarnNetworkIdleTimeout',
  ({ url, chars }: { url: string; chars: number }) =>
    `[scraper]   network-idle timed out before classification — page may not be fully hydrated (${chars} chars): ${url}`,
  'warn',
);

// NOT a drop: the job passed every filter and is only out of geographic reach,
// so it is withheld from notifications and badged "geo" in the dashboard.
export const scraperGeoRestricted = entry(
  'scraperGeoRestricted',
  ({
    url,
    reason,
    title,
    company,
  }: {
    url: string;
    reason: string;
    locations: string[];
    title?: string;
    company?: string;
    posted?: string;
  }) =>
    `[scraper]   geo-restricted[${reason}] ${title ? `${title} — ` : ''}${company ?? ''} ${url}`,
);

// Not a drop — the job is kept, only its fingerprint is withheld from the store.
export const scraperSkipSimhashStore = entry(
  'scraperSkipSimhashStore',
  ({ url }: { url: string }) =>
    `[scraper]   simhash not stored — page was not fully hydrated: ${url}`,
  'debug',
);

export const scraperWarnOnEntryFailed = entry(
  'scraperWarnOnEntryFailed',
  ({ err }: { err: unknown }) => `[scraper]   onEntry callback failed: ${err}`,
  'warn',
);

export const scraperDebugLangInput = {
  event: 'scraperDebugLangInput',
  log: ({ langSource, langText }: { langSource: string; langText: string }): void =>
    _logEvent(
      'scraperDebugLangInput',
      { langSource, langLen: langText.length, preview: langText.slice(0, 200) },
      `[scraper]   lang-input[src=${langSource} len=${langText.length}]: ${langText.slice(0, 200).replace(/\s+/g, ' ')}`,
      'debug',
    ),
};

// ── Scraper — phase-1 drops (pre-classification) ─────────────────────────────

export const scraperDropBotChallenge = simpleDrop(
  'scraperDropBotChallenge',
  'bot-challenge',
  'warn',
);

export const scraperDropBotBlock = simpleDrop('scraperDropBotBlock', 'bot-block', 'warn');

export const scraperDropEmptyPage = simpleDrop('scraperDropEmptyPage', 'empty-page-text', 'warn');

export const scraperRetryNextFetch = entry(
  'scraperRetryNextFetch',
  ({ url, reason }: { url: string; reason: string }) =>
    `[scraper]   left for the next fetch: ${url} (${reason})`,
  'warn',
);

export const scraperReadAsPosting = entry(
  'scraperReadAsPosting',
  ({ url, posting }: { url: string; posting: string }) =>
    `[scraper]   listed link read as its posting: ${url} → ${posting}`,
  'debug',
);

export const scraperBlacklistedUrl = entry(
  'scraperBlacklistedUrl',
  ({ url, entry: listed }: { url: string; entry: string }) =>
    `[scraper]   listed link skipped, on BLACKLISTED_URLS (${listed}): ${url}`,
  'debug',
);

export const scraperFileLink = entry(
  'scraperFileLink',
  ({ url, extension }: { url: string; extension: string }) =>
    `[scraper]   listed link skipped, a .${extension} file, not a page: ${url}`,
  'debug',
);

export const scraperListReloadEmpty = entry(
  'scraperListReloadEmpty',
  ({ url }: { url: string }) => `[scraper] list page drew nothing, loading it once more: ${url}`,
  'warn',
);

export const scraperListPage = entry(
  'scraperListPage',
  ({ url, postings }: { url: string; postings: number }) =>
    `[scraper]   list page read as a listing, not a posting: ${url} (${postings} postings)`,
);

export const scraperWarnListPageNotRecorded = entry(
  'scraperWarnListPageNotRecorded',
  ({ url, error }: { url: string; error: string }) =>
    `[scraper]   list page not put on record, the next run reads it again: ${url} (${error})`,
  'warn',
);

export const scraperDropNoKeywords = dropEntry(
  'scraperDropNoKeywords',
  ({ found, min }: { url: string; title: string; found: string[]; min: number }) =>
    found.length === 0 ? 'no-keywords' : `keywords=${found.length}/${min}`,
  ({ title, found }) => `title="${title}"${found.length > 0 ? ` found=${found.join(',')}` : ''}`,
);

export const scraperDropWorkTypeMismatch = simpleDrop(
  'scraperDropWorkTypeMismatch',
  'workTypeMismatch',
);

export const scraperDropExcludedLocation = dropEntry(
  'scraperDropExcludedLocation',
  () => 'excluded-location',
  ({ location }: { url: string; location: string }) => location,
);

/** Not a drop yet: the text claims a borderless role, so the model's reading decides. */
export const scraperDropNotAllowedLocation = dropEntry(
  'scraperDropNotAllowedLocation',
  () => 'not-allowed-location',
  ({ location }: { url: string; location: string }) => location,
);

export const scraperDropHandlerFilter = dropEntry(
  'scraperDropHandlerFilter',
  ({ filter }: { url: string; filter: string }) => `filter=${filter}`,
);

// How the reason of every drop above starts, and the blacklist's: the checks made before the
// fingerprint gate, from the listing's own facts.
const FREE_CHECK_REASONS = [
  'bot-challenge',
  'bot-block',
  'empty-page-text',
  'no-keywords',
  'keywords=',
  'workTypeMismatch',
  'excluded-location',
  'not-allowed-location',
  'filter=',
  'blacklisted-company=',
];

/** A stored reason one of those checks gave, with no model asked. */
export function isFreeCheckReason(reason: string | null): boolean {
  return reason !== null && FREE_CHECK_REASONS.some((head) => reason.startsWith(head));
}

/** Not a drop: a copy stating no work type or place is screened with what its copies state. */
export const scraperCopiesFacts = entry(
  'scraperCopiesFacts',
  ({ url, workTypes, location }: { url: string; workTypes: string[]; location: string }) =>
    `[scraper]   screened as its copies state: ${url} → ${[workTypes.join('/'), location].filter(Boolean).join(', ')}`,
  'debug',
);

// ── Scraper — phase-2 drops (post-classification) ────────────────────────────

export const scraperDropSimhashDup = dropEntry(
  'scraperDropSimhashDup',
  ({ distance }: { url: string; matchedUrl: string; distance: number }) =>
    `simhash-dup dist=${distance}`,
  ({ matchedUrl }) => `~ ${matchedUrl}`,
);

/** The page fingerprints like a job on record: merged into it as another address. */
export const scraperMergeSimhashDup = entry(
  'scraperMergeSimhashDup',
  ({ url, matchedUrl, distance }: { url: string; matchedUrl: string; distance: number }) =>
    `[scraper]   merge[simhash dist=${distance}] ${url} ~ ${matchedUrl}`,
);

export const scraperDropStopWord = dropEntry(
  'scraperDropStopWord',
  ({ stopWord }: { url: string; stopWord: string; title: string }) => `stop-word=${stopWord}`,
  ({ title }) => `"${title}"`,
);

export const scraperDropBlacklistedCompany = dropEntry(
  'scraperDropBlacklistedCompany',
  ({ company }: { url: string; company: string; title: string }) =>
    `blacklisted-company=${company}`,
  ({ title }) => `"${title}"`,
);

// `lang` comes from franc/cld3, so it is set for a detected-language drop and
// absent for the LLM's language-requirement verdict, which names no language.
export const scraperDropLang = dropEntry(
  'scraperDropLang',
  ({ langSource, lang }: { url: string; langSource: string; lang?: string }) =>
    `lang=${langSource}${lang ? `=${lang.toUpperCase()}` : ''}`,
);

export const scraperDropIsJobFalse = simpleDrop('scraperDropIsJobFalse', 'isJob=false');

export const scraperDropAge = dropEntry(
  'scraperDropAge',
  ({ maxDays }: { url: string; maxDays: number; posted: string; daysAgo: number }) =>
    `age>${maxDays}d`,
  ({ posted, daysAgo }) => `posted="${posted}" → ${daysAgo}d ago`,
);

export const scraperDropIsRemoteFalse = simpleDrop('scraperDropIsRemoteFalse', 'isRemote=false');

export const scraperDropIsRelevantFalse = simpleDrop(
  'scraperDropIsRelevantFalse',
  'isRelevant=false',
);

export const scraperDropUsEligibility = simpleDrop(
  'scraperDropUsEligibility',
  'requiresGovEligibility=true',
);

export const scraperDropBelowSalary = simpleDrop('scraperDropBelowSalary', 'belowMinSalary=true');

export const scraperDropPrescreen = dropEntry(
  'scraperDropPrescreen',
  ({ field }: { url: string; field: PrescreenField; probability: number }) => `prescreen:${field}`,
  ({ probability }) => `p=${probability.toFixed(2)}`,
);

/** Not a drop: what the decision model answered, kept for tuning the thresholds. */
export const scraperPrescreen = entry(
  'scraperPrescreen',
  ({ url, answers, cost }: { url: string; answers: PrescreenAnswers; cost: number }) =>
    `[scraper]   prescreen ${url}: ${Object.entries(answers)
      .map(([field, p]) => `${field}=${p.toFixed(2)}`)
      .join(' ')} cost=$${cost.toFixed(5)}`,
  'debug',
);

/** Not a drop: the title and company EXTRACT_MODEL read off a page no board handler knows. */
export const scraperJobNames = entry(
  'scraperJobNames',
  ({ url, title, company, cost }: JobNames & { url: string; cost: number }) =>
    `[scraper]   job names ${url}: title=${title ?? '-'} company=${company ?? '-'} ` +
    `cost=$${cost.toFixed(5)}`,
  'debug',
);

/** The names call failed, so the handler's title and company stand. */
export const scraperJobNamesFailed = entry(
  'scraperJobNamesFailed',
  ({ url, error, isOff }: { url: string; error: string; isOff: boolean }) =>
    `[scraper]   job names failed for ${url}, the handler's title and company stand` +
    `${isOff ? ' (EXTRACT_MODEL off until restart)' : ''}: ${error}`,
  'warn',
);

/** Read-time only, never logged: GHOST_AS_DROPPED shows a likely ghost as this drop. */
export const scraperDropGhost = dropEntry(
  'scraperDropGhost',
  ({ signals }: { url: string; signals: string[] }) => `ghost=${signals.join(',')}`,
);

// ── Google sweep ─────────────────────────────────────────────────────────────

/** Logged only once every query ran: a wall no rotation cleared, a failed rotation or a spent rotation budget ends the sweep without it. */
export const googleSweepDone = entry(
  'googleSweepDone',
  ({
    links,
    pages,
    newLinks,
    boards,
  }: {
    links: number;
    pages: number;
    newLinks: number;
    boards: number;
  }) =>
    `[google]   collected ${links} result links from ${pages} pages, ${newLinks} new (${boards} new ATS boards registered)`,
);

export const googleQueryTrimmed = entry(
  'googleQueryTrimmed',
  ({ dropped }: { dropped: string[] }) =>
    `[google]   queries past Google's word limit left out: ${dropped.join(', ')}`,
  'warn',
);

/** One sweep query: its pass (`title` or `body`) and its `site:` target. A type, since entry() wants an index signature. */
type GoogleQuery = { pass: string; site: string };

const googleQueryLabel = ({ pass, site }: GoogleQuery) => `${pass} ${site}`;

/** `empty`: Google's no-results answer, which a soft-blocked profile serves for every query. */
export type GooglePageVerdict = 'results' | 'empty';

export const googlePage = entry(
  'googlePage',
  ({
    profile,
    page,
    verdict,
    links,
    fresh,
    known,
    ...query
  }: GoogleQuery & {
    profile: string;
    page: number;
    verdict: GooglePageVerdict;
    links: number;
    fresh: number;
    known: number;
  }) =>
    `[google]   ${googleQueryLabel(query)} page ${page} on ${profile}: ${links} links, ${fresh} new, ${known} known${verdict === 'empty' ? ' (no results)' : ''}`,
);

export const googleLink = entry(
  'googleLink',
  ({
    profile,
    page,
    url,
    ...query
  }: GoogleQuery & { profile: string; page: number; url: string }) =>
    `[google]   link ${googleQueryLabel(query)} p${page} on ${profile} ${url}`,
  'debug',
);

/** What the sweep did about a profile's run of empty first pages. */
export type GoogleSoftBlockOutcome = 'rotated' | 'no pool' | 'budget spent';

const SOFT_BLOCK_OUTCOMES: Record<GoogleSoftBlockOutcome, string> = {
  rotated: 'rotating the profile and reading them again',
  'no pool': 'no profile pool to rotate to, reading on',
  'budget spent': "this sweep's extra rotations are spent, reading on",
};

export const googleSoftBlock = entry(
  'googleSoftBlock',
  ({
    profile,
    queries,
    outcome,
  }: {
    profile: string;
    queries: GoogleQuery[];
    outcome: GoogleSoftBlockOutcome;
  }) =>
    `[google]   ${profile} found no results for ${queries.map(googleQueryLabel).join(', ')} in a row — ${SOFT_BLOCK_OUTCOMES[outcome]}`,
  'warn',
);

export const googleWallRotated = entry(
  'googleWallRotated',
  ({ profile, page, ...query }: GoogleQuery & { profile: string; page: number }) =>
    `[google]   bot wall on ${profile} outlasted the timeout at ${googleQueryLabel(query)} page ${page} — rotating the profile and reading the query again from page 1`,
  'warn',
);

// ── Ghost jobs ───────────────────────────────────────────────────────────────

// A warning, not a drop. The job keeps its status, and the gates decide it as before.
export const ghostAssessed = entry(
  'ghostAssessed',
  ({ url, signals }: { url: string; signals: string[] }) =>
    `[ghost] likely ghost ${url}: ${signals.join(', ')}`,
);

/** Every drop event name. Readers treat any record with one of these as a drop. */
export const DROP_EVENTS = new Set(
  [
    scraperDropBotChallenge,
    scraperDropBotBlock,
    scraperDropEmptyPage,
    scraperDropNoKeywords,
    scraperDropWorkTypeMismatch,
    scraperDropExcludedLocation,
    scraperDropNotAllowedLocation,
    scraperDropHandlerFilter,
    scraperDropSimhashDup,
    scraperDropStopWord,
    scraperDropBlacklistedCompany,
    scraperDropLang,
    scraperDropIsJobFalse,
    scraperDropAge,
    scraperDropIsRemoteFalse,
    scraperDropIsRelevantFalse,
    scraperDropUsEligibility,
    scraperDropBelowSalary,
    scraperDropPrescreen,
    scraperDropGhost,
  ].map((d) => d.event),
);
