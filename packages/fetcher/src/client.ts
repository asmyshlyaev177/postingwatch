import { config } from '@postingwatch/core/config';
import type { JobFacts } from '@postingwatch/core/types';
import type {
  AtsBoard,
  AtsBoardKey,
  FetchStateRequest,
  HealthAnswer,
  LinksResponse,
  ListPagesRequest,
  RecheckCandidate,
  RegisterBoardsResponse,
  SiteWall,
  SubmitResult,
} from '@postingwatch/api/contract';

const REQUEST_TIMEOUT_MS = 30_000;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = config.api.url.replace(/\/$/, '');
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(
      `PostingWatch API unreachable at ${base} (${err instanceof Error ? err.message : String(err)}) — start it with \`pnpm start\``,
      { cause: err },
    );
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(
      `PostingWatch API ${method} ${path} → ${res.status}${detail ? `: ${detail}` : ''}`,
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** The API must answer, its store ready, before anything is fetched: a posting with nowhere to go is lost. */
export async function checkApi(): Promise<void> {
  const health = await request<HealthAnswer>('GET', '/api/health');
  if (health.starting) {
    throw new Error(
      'PostingWatch API is still starting; run again once the dashboard shows the list',
    );
  }
}

/** Which links are new; the API claims them for this fetch in the same call. */
export function filterLinks(urls: string[]): Promise<LinksResponse> {
  return request('POST', '/api/links', { urls });
}

export function submitJob(facts: JobFacts): Promise<SubmitResult> {
  return request('POST', '/api/jobs', facts);
}

/** Declares whether a run is in flight, so the digest's quiet window waits on it
 *  rather than on submissions alone. The walls of a finished run ride along. */
export function setFetchState(
  active: boolean,
  startedAt: number,
  walls: SiteWall[] = [],
): Promise<void> {
  return request('POST', '/api/fetch/state', {
    active,
    walls,
    startedAt,
  } satisfies FetchStateRequest);
}

/** Every URL on record and every list page the link check still skips. */
export function knownUrls(): Promise<string[]> {
  return request('GET', '/api/urls');
}

/** Pages read as listings; the link check skips each for a few days after its read. */
export function recordListPages(urls: string[]): Promise<void> {
  return request('POST', '/api/list-pages', { urls } satisfies ListPagesRequest);
}

/** The ATS board registry, which the API keeps so it outlives the URL record. */
export function listBoards(): Promise<AtsBoard[]> {
  return request('GET', '/api/ats/boards');
}

/** Boards a sweep discovered; those already on record are left as they are. */
export function registerBoards(boards: AtsBoardKey[]): Promise<RegisterBoardsResponse> {
  return request('POST', '/api/ats/boards', { boards });
}

/** How this sweep's reads went. */
export function recordPolls(boards: AtsBoard[]): Promise<void> {
  return request('PUT', '/api/ats/boards', { boards });
}

/** Notified postings of `site` the API wants read again, for a closure soon after posting. */
export function recheckCandidates(site: string): Promise<RecheckCandidate[]> {
  return request('GET', `/api/rechecks?site=${encodeURIComponent(site)}`);
}

/** What the second look at a posting found; the API dates the look and records a closure. */
export function recordRecheck(id: number, closed: boolean): Promise<void> {
  return request('POST', `/api/jobs/${id}/recheck`, { closed });
}
