import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import * as fmt from '@postingwatch/core/log-formats';
import { matchesSearchTitle, type SearchMatch } from '@postingwatch/core/search-match';
import { findKeywords } from '@postingwatch/core/utils';
import * as api from '../client.js';
import { descriptionMarkdown, htmlToText } from './detail-page.js';
import type { AtsJob } from '../ats/providers.js';
import { PROVIDERS, boardFromUrl, providerByName } from '../ats/providers.js';
import {
  applyPollResult,
  boardKey,
  type PollOutcome,
  harvestBoards,
  selectDueBoards,
} from '../ats/registry.js';
import type { AtsBoard } from '@postingwatch/api/contract';
import { runPool } from '../pool.js';
import { DETAIL_SOURCE, LIST_SOURCE, type CachedPosting, type SiteHandler } from './types.js';
import { workTypesOf } from './work-type.js';

/**
 * Reads employer job boards straight from their ATS vendor's public JSON.
 * What the list call carries, and why nothing is fetched: ../ats/CLAUDE.md.
 */

// One Ashby board decompresses to 32.5MB and times out at 20s with 700 others
// in flight. It has to succeed once — after that its ETag revalidates free.
const LIST_TIMEOUT_MS = 90_000;

/** Job by URL, for the detail phase. Cleared and refilled once per run. */
const jobsByUrl = new Map<string, AtsJob>();

/** A posting with no date is kept: silence is not evidence that it is stale. */
function withinAgeWindow(job: AtsJob, now: number): boolean {
  if (!job.postedAt || config.maxAgeDays === 0) return true;
  return job.postedAt >= now - config.maxAgeDays * 86_400_000;
}

/**
 * The union of the page-text keywords and the search titles. The page-text set
 * alone ("react", "typescript") misses the roles the sweep is built to find,
 * whose titles say "Frontend Engineer" and nothing else.
 */
function titleTerms(): string[] {
  return [...config.keywords, ...config.googleSearchKeywords].map((k) => k.toLowerCase());
}

/** A title holding a page-text keyword, or the search titles as GOOGLE_SEARCH_MATCH asks;
 *  everything passes with nothing to screen on. */
function matchesTitle(
  title: string,
  keywords: readonly string[] = config.keywords,
  titles: readonly string[] = config.googleSearchKeywords,
  match: SearchMatch = config.googleSearchMatch,
): boolean {
  if (keywords.length === 0 && titles.length === 0) return true;
  return findKeywords(title, [...keywords]).length > 0 || matchesSearchTitle(title, titles, match);
}

/** Kept for the detail phase: a URL, a title the run searches for, and a date inside the window. */
function isWanted(job: AtsJob, now: number): boolean {
  return !!job.url && matchesTitle(job.title) && withinAgeWindow(job, now);
}

// `jobs` holds only the wanted postings and `parsed` counts them all: keeping every body until the last of
// 2,600 boards answered put 82,000 postings and 700 MB in the fetcher's heap to keep 213 (2026-11-04).
type PollResult = { outcome: PollOutcome; jobs: AtsJob[]; parsed: number; etag?: string };

async function pollBoard(board: AtsBoard, now: number): Promise<PollResult> {
  const provider = providerByName(board.provider);
  if (!provider) return { outcome: 'missing', jobs: [], parsed: 0 };
  try {
    const isXml = provider.format === 'xml';
    const res = await fetch(provider.listUrl(board.token), {
      headers: {
        Accept: isXml ? 'application/xml, application/atom+xml, text/xml' : 'application/json',
        ...(board.etag ? { 'If-None-Match': board.etag } : {}),
      },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
    // Nothing has changed since the last poll, and the body is empty.
    if (res.status === 304) return { outcome: 'unchanged', jobs: [], parsed: 0 };
    if (res.status === 404 || res.status === 410)
      return { outcome: 'missing', jobs: [], parsed: 0 };
    if (!res.ok) return { outcome: 'error', jobs: [], parsed: 0 };
    const jobs = provider.parse(isXml ? await res.text() : await res.json(), board.token);
    return {
      outcome: 'ok',
      jobs: jobs.filter((job) => isWanted(job, now)),
      parsed: jobs.length,
      etag: res.headers.get('etag') ?? undefined,
    };
  } catch (err) {
    log(
      `[ats]   ${board.provider}/${board.token} failed: ${err instanceof Error ? err.message : err}`,
      'warn',
    );
    return { outcome: 'error', jobs: [], parsed: 0 };
  }
}

/** Polls each vendor in its own pool, so one vendor's cap can't slow the rest. */
async function pollAll(boards: AtsBoard[], now: number): Promise<Map<string, PollResult>> {
  const byProvider = new Map<string, AtsBoard[]>();
  for (const b of boards) {
    const group = byProvider.get(b.provider) ?? [];
    group.push(b);
    byProvider.set(b.provider, group);
  }
  const out = new Map<string, PollResult>();
  await Promise.all(
    [...byProvider].map(async ([name, group]) => {
      const limits = providerByName(name)?.limits ?? { concurrency: config.ats.concurrency };
      const results = await runPool(group, limits, (board) => pollBoard(board, now));
      group.forEach((board, i) => out.set(boardKey(board), results[i]));
    }),
  );
  return out;
}

type ProviderStats = {
  ok: number;
  unchanged: number;
  missing: number;
  failed: number;
  postings: number;
};

// One company can legitimately have no openings; five answering 200 and parsing
// to nothing means the vendor changed its payload shape.
const BROKEN_PROVIDER_MIN_BOARDS = 5;

function tallyProviders(
  due: AtsBoard[],
  results: Map<string, PollResult>,
): Map<string, ProviderStats> {
  const stats = new Map<string, ProviderStats>();
  for (const board of due) {
    const result = results.get(boardKey(board));
    if (!result) continue;
    const s = stats.get(board.provider) ?? {
      ok: 0,
      unchanged: 0,
      missing: 0,
      failed: 0,
      postings: 0,
    };
    if (result.outcome === 'ok') s.ok++;
    if (result.outcome === 'unchanged') s.unchanged++;
    if (result.outcome === 'missing') s.missing++;
    if (result.outcome === 'error') s.failed++;
    s.postings += result.parsed;
    stats.set(board.provider, s);
  }
  return stats;
}

/** Vendors that answered but parsed to nothing, worst case first. */
function brokenProviders(stats: Map<string, ProviderStats>): string[] {
  return [...stats]
    .filter(([, s]) => s.ok >= BROKEN_PROVIDER_MIN_BOARDS && s.postings === 0)
    .map(([name]) => name);
}

/**
 * A broken vendor logs at error level but does not stop the run — the others
 * still have jobs. Only a sweep where nothing answered at all throws.
 */
function reportSweepHealth(due: AtsBoard[], stats: Map<string, ProviderStats>): void {
  for (const provider of brokenProviders(stats)) {
    fmt.atsProviderBroken.log({ provider, boards: stats.get(provider)!.ok });
  }
  const failed = [...stats.values()].reduce((n, s) => n + s.failed, 0);
  if (due.length > 0 && failed === due.length) {
    throw new Error(`every one of ${due.length} ATS board polls failed`);
  }
}

/**
 * A vendor whose cross-customer search answers needs no board poll. One that
 * answers with nothing falls back to its boards — see ../ats/CLAUDE.md.
 */
async function searchGlobally(terms: string[]): Promise<{ jobs: AtsJob[]; covered: Set<string> }> {
  const jobs: AtsJob[] = [];
  const covered = new Set<string>();
  const opts = {
    terms,
    maxAgeDays: config.maxAgeDays,
    // Narrowing at the source is only safe while nothing but remote is wanted.
    remoteOnly: config.workTypes.length === 1 && config.workTypes[0] === 'remote',
  };
  await Promise.all(
    PROVIDERS.filter((p) => p.listAll).map(async (provider) => {
      try {
        const found = await provider.listAll!(opts);
        if (found.length === 0) return;
        jobs.push(...found);
        covered.add(provider.name);
      } catch (err) {
        log(
          `[ats]   ${provider.name} global search failed: ${err instanceof Error ? err.message : err}`,
          'warn',
        );
      }
    }),
  );
  return { jobs, covered };
}

async function fetchListLinks(): Promise<string[]> {
  jobsByUrl.clear();
  const now = Date.now();
  const terms = titleTerms();
  const discovered = harvestBoards(await api.knownUrls());
  if (discovered.length > 0) await api.registerBoards(discovered);
  const boards = await api.listBoards();

  const global = await searchGlobally(terms);
  for (const job of global.jobs) {
    // Screened on title like the board path: the vendor's search matches the
    // body too, which turns "React" in a backend posting into a false hit.
    if (isWanted(job, now)) jobsByUrl.set(job.url, job);
  }

  const due = selectDueBoards(
    boards.filter((b) => !global.covered.has(b.provider)),
    config.ats.boardsPerRun,
    config.ats.maxMisses,
  );
  if (due.length === 0) {
    log(`[ats]   ${global.jobs.length} postings from global search, no boards to poll`);
    return [...jobsByUrl.keys()];
  }

  const results = await pollAll(due, now);

  let scanned = global.jobs.length;
  for (const result of results.values()) {
    scanned += result.parsed;
    for (const job of result.jobs) jobsByUrl.set(job.url, job);
  }

  await api.recordPolls(
    due.map((board) => {
      const result = results.get(boardKey(board))!;
      return applyPollResult(board, result.outcome, now, result.etag);
    }),
  );

  const stats = tallyProviders(due, results);
  fmt.atsSweep.log({
    polled: due.length,
    known: boards.length,
    unchanged: [...stats.values()].reduce((n, s) => n + s.unchanged, 0),
    failed: [...stats.values()].reduce((n, s) => n + s.failed, 0),
    postings: scanned,
    matching: jobsByUrl.size,
  });
  reportSweepHealth(due, stats);
  return [...jobsByUrl.keys()];
}

/**
 * The header and body as a browser fetch reads them, so a job found here and through
 * the Google sweep fingerprints the same; the header names the arrangement for the classifier.
 */
export function postingText(job: AtsJob): string {
  const header = [
    job.title,
    job.company,
    job.location,
    job.workType ? `Workplace: ${job.workType}` : '',
  ]
    .filter(Boolean)
    .join(' — ');
  return `${header}\n\n${htmlToText(job.descriptionHtml)}`.trim();
}

/**
 * The posting the list call already downloaded, as its facts. SmartRecruiters is
 * the one provider whose list omits the body, so it is fetched here — for the
 * handful of URLs that survived dedup, not for every posting on the board.
 */
async function readCachedPosting(url: string): Promise<CachedPosting | null> {
  const job = jobsByUrl.get(url);
  if (!job) return null;
  if (!job.descriptionHtml) {
    const provider = providerByName(boardFromUrl(job.url)?.provider ?? '');
    job.descriptionHtml = (await provider?.hydrate?.(job)) ?? '';
  }
  const posting: CachedPosting = {
    text: postingText(job),
    title: job.title,
    company: job.company,
    description: descriptionMarkdown(job.descriptionHtml),
  };
  if (job.postedAt) posting.posted = new Date(job.postedAt).toISOString();
  if (job.location) posting.location = job.location;
  // From the payload: a rendered page's JSON-LD could say remote and nothing else.
  const workTypes = workTypesOf(job.workType);
  if (workTypes.length > 0) posting.workTypes = workTypes;
  return posting;
}

export const atsHandler: SiteHandler = {
  name: 'ats',
  requiredFields: ['company', 'posted', 'description'],
  listSource: { kind: LIST_SOURCE.feed, fetchLinks: fetchListLinks },
  detailSource: { kind: DETAIL_SOURCE.cached, read: readCachedPosting },
};

export const __testing = {
  searchGlobally,
  jobsByUrl,
  matchesTitle,
  withinAgeWindow,
  tallyProviders,
  brokenProviders,
  reportSweepHealth,
  BROKEN_PROVIDER_MIN_BOARDS,
};
