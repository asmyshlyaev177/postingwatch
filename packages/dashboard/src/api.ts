import type {
  FetchRunState,
  Health,
  JobCounts,
  JobDetail,
  JobEvent,
  JobStatus,
  JobsPage,
  SettingsOptions,
  SettingsUpdate,
  SettingsView,
  SiteReport,
} from '@jobbot/api/contract';

export type {
  DegradedSite,
  FetchRunState,
  GhostAssessment,
  Job,
  JobCounts,
  JobDetail,
  JobEvent,
  JobStatus,
} from '@jobbot/api/contract';
export type {
  SecretKey,
  Settings,
  SettingsOptions,
  SettingsUpdate,
  SettingsView,
} from '@jobbot/api/contract';
export type {
  JobSignals,
  ListingWall,
  SampleKind,
  SiteHealth,
  SiteProblem,
  SiteReport,
} from '@jobbot/api/contract';

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

interface JobsParams {
  status: JobStatus[];
  /** Only likely ghosts, whatever their status. */
  ghost?: boolean;
  q: string;
  /** The window in days; left out, the API applies MAX_AGE_DAYS, and 0 means no window. */
  days?: number;
  before?: number;
}

function windowParams({ q, days }: Pick<JobsParams, 'q' | 'days'>): URLSearchParams {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (days !== undefined) params.set('days', String(days));
  return params;
}

export function fetchJobs({ status, ghost, q, days, before }: JobsParams): Promise<JobsPage> {
  const params = windowParams({ q, days });
  for (const s of status) params.append('status', s);
  if (ghost) params.set('ghost', '1');
  if (before !== undefined) params.set('before', String(before));
  return getJson(`/api/jobs?${params}`);
}

/** One job with the facts it was submitted with; null once it is off the record, merged or aged out. */
export async function fetchJob(id: number): Promise<JobDetail | null> {
  const res = await fetch(`/api/jobs/${id}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as JobDetail;
}

/** What each tab holds under the same window and search as the list. */
export function fetchCounts(params: Pick<JobsParams, 'q' | 'days'>): Promise<JobCounts> {
  return getJson(`/api/jobs/counts?${windowParams(params)}`);
}

export function fetchHealth(): Promise<Health> {
  return getJson('/api/health');
}

/** Every site's report under the same window as the list. */
export function fetchSiteHealth(days?: number): Promise<SiteReport[]> {
  return getJson(`/api/site-health?${windowParams({ q: '', days })}`);
}

export function fetchSettings(): Promise<SettingsView> {
  return getJson('/api/settings');
}

/** What the settings form suggests: languages the detectors know, places on
 *  record plus the gazetteer, and every company seen. */
export function fetchOptions(): Promise<SettingsOptions> {
  return getJson('/api/options');
}

/** A patch: what it leaves out keeps its stored value. The API answers with the
 *  settings as they now stand, so the form never guesses what it saved. */
export async function saveSettings(update: SettingsUpdate): Promise<SettingsView> {
  const res = await fetch('/api/settings', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(update),
  });
  const body = (await res.json()) as SettingsView & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

/** How far a caller has read, and of which run — a cursor means nothing without it. */
export interface RunCursor {
  runId: number | null;
  since: number;
}

function runParams({ runId, since }: RunCursor): URLSearchParams {
  const params = new URLSearchParams({ since: String(since) });
  if (runId !== null) params.set('runId', String(runId));
  return params;
}

/**
 * The fetch run: its state and the log lines from the cursor on. All three
 * verbs answer the same shape, so the button never has to guess what it did.
 */
async function callRun(method: string, at: RunCursor): Promise<FetchRunState> {
  const res = await fetch(`/api/fetch/run?${runParams(at)}`, {
    method,
    // Not decoration: a cross-site POST cannot set this header without a
    // preflight, and the API refuses one. See the route.
    headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
  });
  const body = (await res.json()) as FetchRunState & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

export const startFetchRun = (at: RunCursor): Promise<FetchRunState> => callRun('POST', at);
export const stopFetchRun = (at: RunCursor): Promise<FetchRunState> => callRun('DELETE', at);

/** The run's output as it arrives; the returned function closes the stream. */
export function subscribeRun(at: RunCursor, onState: (state: FetchRunState) => void): () => void {
  const source = new EventSource(`/api/fetch/log?${runParams(at)}`);
  source.onmessage = (message) => onState(JSON.parse(message.data as string) as FetchRunState);
  return () => source.close();
}

/** Job events as the API pushes them; the returned function closes the stream. */
export function subscribe(onEvent: (event: JobEvent) => void): () => void {
  const source = new EventSource('/api/events');
  source.onmessage = (message) => onEvent(JSON.parse(message.data as string) as JobEvent);
  return () => source.close();
}
