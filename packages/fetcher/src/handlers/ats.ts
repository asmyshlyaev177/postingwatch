import { config } from '@jobbot/core/config';
import { log } from '@jobbot/core/debug';
import * as fmt from '@jobbot/core/log-formats';
import { matchesSearchTitle, type SearchMatch } from '@jobbot/core/search-match';
import { findKeywords } from '@jobbot/core/utils';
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
import type { AtsBoard } from '@jobbot/api/contract';
import type { SiteHandler } from './types.js';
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

type PollResult = { outcome: PollOutcome; jobs: AtsJob[]; etag?: string };

async function pollBoard(board: AtsBoard): Promise<PollResult> {
  const provider = providerByName(board.provider);
  if (!provider) return { outcome: 'missing', jobs: [] };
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
    if (res.status === 304) return { outcome: 'unchanged', jobs: [] };
    if (res.status === 404 || res.status === 410) return { outcome: 'missing', jobs: [] };
    if (!res.ok) return { outcome: 'error', jobs: [] };
    return {
      outcome: 'ok',
      jobs: provider.parse(isXml ? await res.text() : await res.json(), board.token),
      etag: res.headers.get('etag') ?? undefined,
    };
  } catch (err) {
    log(
      `[ats]   ${board.provider}/${board.token} failed: ${err instanceof Error ? err.message : err}`,
      'warn',
    );
    return { outcome: 'error', jobs: [] };
  }
}

/**
 * At most `concurrency` in flight, and no more often than `perSecond`. Starts
 * are spaced rather than batched, so the rate cap holds across the whole pool.
 */
async function runPool<T, R>(
  items: T[],
  limits: { concurrency: number; perSecond?: number },
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  const minGapMs = limits.perSecond ? 1000 / limits.perSecond : 0;
  let next = 0;
  let nextStartAt = 0;

  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      if (minGapMs > 0) {
        const wait = Math.max(0, nextStartAt - Date.now());
        nextStartAt = Math.max(Date.now(), nextStartAt) + minGapMs;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      results[i] = await task(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limits.concurrency, items.length) }, worker));
  return results;
}

/** Polls each vendor in its own pool, so one vendor's cap can't slow the rest. */
async function pollAll(boards: AtsBoard[]): Promise<Map<string, PollResult>> {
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
      const results = await runPool(group, limits, pollBoard);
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
    s.postings += result.jobs.length;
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
    if (!job.url || !matchesTitle(job.title) || !withinAgeWindow(job, now)) continue;
    jobsByUrl.set(job.url, job);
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

  const results = await pollAll(due);

  let scanned = global.jobs.length;
  for (const result of results.values()) {
    scanned += result.jobs.length;
    for (const job of result.jobs) {
      if (!job.url || !matchesTitle(job.title) || !withinAgeWindow(job, now)) continue;
      jobsByUrl.set(job.url, job);
    }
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
 * A JobPosting JSON-LD plus the body, so a job found here and through the Google
 * sweep fingerprints the same. `<` is escaped: a body may carry `</script>`.
 */
export function renderJobPage(job: AtsJob): { html: string; text: string } {
  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: job.title,
    description: job.descriptionHtml,
    hiringOrganization: { '@type': 'Organization', name: job.company },
  };
  if (job.postedAt) jsonLd.datePosted = new Date(job.postedAt).toISOString();
  if (job.location) {
    jsonLd.jobLocation = {
      '@type': 'Place',
      address: { '@type': 'PostalAddress', addressLocality: job.location },
    };
  }
  if (job.workType === 'remote') jsonLd.jobLocationType = 'TELECOMMUTE';

  const header = [
    job.title,
    job.company,
    job.location,
    job.workType ? `Workplace: ${job.workType}` : '',
  ]
    .filter(Boolean)
    .join(' — ');

  return {
    html:
      `<html><head><script type="application/ld+json">` +
      `${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script></head>` +
      `<body><main>${job.descriptionHtml}</main></body></html>`,
    text: `${header}\n\n${htmlToText(job.descriptionHtml)}`.trim(),
  };
}

/**
 * Serves the posting the list call already downloaded. SmartRecruiters is the
 * one provider whose list omits the body, so it is fetched here — for the
 * handful of URLs that survived dedup, not for every posting on the board.
 */
async function fetchDetailContent(url: string): Promise<{ html: string; text: string } | null> {
  const job = jobsByUrl.get(url);
  if (!job) return null;
  if (!job.descriptionHtml) {
    const provider = providerByName(boardFromUrl(job.url)?.provider ?? '');
    job.descriptionHtml = (await provider?.hydrate?.(job)) ?? '';
  }
  return renderJobPage(job);
}

const jobAt = (url?: string): AtsJob | undefined => (url ? jobsByUrl.get(url) : undefined);

/**
 * Reads the posting the list call returned, not the rendered page — each vendor's
 * own handler insists on a DOM the synthesized page does not have.
 */
function parseDetailPage(_html: string, url?: string) {
  const job = jobAt(url);
  if (!job) return {};
  return {
    title: job.title,
    company: job.company,
    date: job.postedAt ? new Date(job.postedAt).toISOString() : '',
    description: descriptionMarkdown(job.descriptionHtml),
  };
}

export const atsHandler: SiteHandler = {
  name: 'ats',
  requiredFields: ['company', 'posted', 'description'],
  fetchListLinks,
  fetchDetailContent,
  parseDetailPage,
  // From the payload too: the rendered page's JSON-LD cannot say hybrid or on-site.
  parseWorkTypes: (_html, url) => workTypesOf(jobAt(url)?.workType ?? null),
  parseLocation: (_html, url) => jobAt(url)?.location || null,
};

export const __testing = {
  searchGlobally,
  jobsByUrl,
  matchesTitle,
  withinAgeWindow,
  runPool,
  tallyProviders,
  brokenProviders,
  reportSweepHealth,
  BROKEN_PROVIDER_MIN_BOARDS,
};
