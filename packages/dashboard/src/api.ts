import ReconnectingWebSocket from 'partysocket/ws';
import type {
  BrowserContainerStatus,
  FetchRunState,
  FetchSchedule,
  FetchScheduleUpdate,
  GhostAssessment,
  HandlerDrift,
  HealthAnswer,
  JobCounts,
  JobDetail,
  JobEvent,
  JobStatus,
  JobsPage,
  ModelTestRequest,
  ModelTestResult,
  MonitorList,
  OpenedBrowser,
  SearchDraft,
  SettingsListEdit,
  SettingsOptions,
  SettingsUpdate,
  SettingsView,
  SiteReport,
  TelegramChannels,
} from '@postingwatch/api/contract';

export type {
  BrowserContainerStatus,
  ContainerCheck,
  DegradedSite,
  ModelOutage,
  FetchRunState,
  FetchSchedule,
  FetchScheduleUpdate,
  GhostAssessment,
  Health,
  HealthAnswer,
  Job,
  JobCounts,
  JobDetail,
  JobEvent,
  JobStatus,
  ModelTestRequest,
  ModelTestResult,
} from '@postingwatch/api/contract';
export type {
  ChannelReport,
  TelegramChannels,
  TelegramDiscovery,
} from '@postingwatch/api/contract';
export type {
  MonitorList,
  SearchDraft,
  SecretKey,
  Settings,
  SettingsListEdit,
  SettingsOptions,
  SettingsUpdate,
  SettingsView,
} from '@postingwatch/api/contract';
export type {
  FieldDrift,
  HandlerDrift,
  JobSignals,
  ListingWall,
  ParsedField,
  SampleKind,
  SiteHealth,
  SiteProblem,
  SiteReport,
} from '@postingwatch/api/contract';

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * A write, answered with JSON or with `{error}`. The content-type is not decoration: a
 * cross-site page cannot send it without a preflight, and the API refuses the preflight.
 */
async function sendJson<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(answer.error ?? `HTTP ${res.status}`);
  return answer;
}

interface JobsParams {
  status: JobStatus[];
  /** Only likely ghosts, whatever their status. */
  ghost?: boolean;
  q: string;
  /** The window in days; left out, the API applies MAX_AGE_DAYS, and 0 means no window. */
  days?: number;
  before?: number;
  /** Rows per page; left out, the API's default of 50 (max 200). */
  limit?: number;
}

function windowParams({ q, days }: Pick<JobsParams, 'q' | 'days'>): URLSearchParams {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (days !== undefined) params.set('days', String(days));
  return params;
}

export function fetchJobs({
  status,
  ghost,
  q,
  days,
  before,
  limit,
}: JobsParams): Promise<JobsPage> {
  const params = windowParams({ q, days });
  for (const s of status) params.append('status', s);
  if (ghost) params.set('ghost', '1');
  if (before !== undefined) params.set('before', String(before));
  if (limit !== undefined) params.set('limit', String(limit));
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

export function fetchHealth(): Promise<HealthAnswer> {
  return getJson('/api/health');
}

/** Every site's report under the same window as the list. */
export function fetchSiteHealth(days?: number): Promise<SiteReport[]> {
  return getJson(`/api/site-health?${windowParams({ q: '', days })}`);
}

/** Handlers whose fields stopped parsing: no window, it is the state the last runs left. */
export function fetchHandlerHealth(): Promise<HandlerDrift[]> {
  return getJson('/api/handler-health');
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
export function saveSettings(update: SettingsUpdate): Promise<SettingsView> {
  return sendJson('PATCH', '/api/settings', update);
}

/** Block or Unblock from a job's page: the API edits the stored list itself, so this tab's copy
 *  of it, however old, drops no entry another tab added. */
export function patchSettingsList(edit: SettingsListEdit): Promise<SettingsView> {
  return sendJson('POST', '/api/settings/lists', edit);
}

/** The monitors the sweep window can be pinned to, as xrandr names them on the API's machine. */
export function fetchMonitors(): Promise<MonitorList> {
  return getJson('/api/monitors');
}

/** One tiny request to a model, nothing saved: the key typed in the form, else the stored one. */
export function testModel(request: ModelTestRequest): Promise<ModelTestResult> {
  return sendJson('POST', '/api/settings/test-model', request);
}

/** One model call: the search described in words, drafted into filter settings. Nothing saved. */
export function fetchSearchDraft(brief: string): Promise<SearchDraft> {
  return sendJson('POST', '/api/settings/draft', { brief });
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

// Every verb on the fetch run answers its state and the log from the cursor on, so the
// button never has to guess what it did.
export const startFetchRun = (at: RunCursor): Promise<FetchRunState> =>
  sendJson('POST', `/api/fetch/run?${runParams(at)}`);
export const stopFetchRun = (at: RunCursor): Promise<FetchRunState> =>
  sendJson('DELETE', `/api/fetch/run?${runParams(at)}`);

/** When the API starts runs of its own, and when the next one is due. */
export const getFetchSchedule = (): Promise<FetchSchedule> => getJson('/api/fetch/schedule');
/** Saves the interval and the switch together; one outside 15..1440 min is a 400. */
export const putFetchSchedule = (update: FetchScheduleUpdate): Promise<FetchSchedule> =>
  sendJson('PUT', '/api/fetch/schedule', update);

/** One model call about the job, from its page: the answer joins its ghost signals. */
export const checkGhost = (id: number): Promise<GhostAssessment> =>
  sendJson('POST', `/api/jobs/${id}/ghost-check`, {});

/** Opens the board's front page in the scraping browser, for a login by hand. */
export const openSiteBrowser = (site: string): Promise<OpenedBrowser> =>
  sendJson('POST', '/api/browser', { site });

/** Whether this machine can run the browser container, and how the image's build went. */
export const fetchBrowserContainer = (): Promise<BrowserContainerStatus> =>
  getJson('/api/browser-container');
/** Checks the machine again, then builds the image if nothing is missing; a 400 while off. */
export const rebuildBrowserContainer = (): Promise<BrowserContainerStatus> =>
  sendJson('POST', '/api/browser-container/build');
/** Runs the container and settles once its view answers; a 409 until the image is built. */
export const startBrowserContainer = async (): Promise<void> => {
  const res = await fetch('/api/browser-container/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
  });
  if (res.ok) return;
  // A 204 carries no JSON, so sendJson cannot read it; a failure carries `{error}` like any write.
  const answer = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(answer.error ?? `HTTP ${res.status}`);
};

/** The channels the last discovery scored, best first, and the run's state. */
export const fetchTelegramChannels = (): Promise<TelegramChannels> =>
  getJson('/api/telegram/channels');
/** Starts a discovery in the background; a 409 while one runs. */
export const startTelegramDiscovery = (): Promise<TelegramChannels> =>
  sendJson('POST', '/api/telegram/discover', {});

// Sockets, not EventSource: two streams a tab used up the six connections a browser keeps per
// origin for all its tabs (dashboard CLAUDE.md). A relative URL opens on the page's origin.

/** The run's output as it arrives. Each opening, a reopening too, starts from `cursor()`. */
export function subscribeRun(
  cursor: () => RunCursor,
  onState: (state: FetchRunState) => void,
): () => void {
  const socket = new ReconnectingWebSocket(() => `/api/fetch/log?${runParams(cursor())}`);
  socket.onmessage = (message) => onState(JSON.parse(message.data as string) as FetchRunState);
  return () => socket.close();
}

/**
 * Job events as the API pushes them; the socket reopens itself after an API restart.
 * `onOpen` hears each opening, and whether one came before it.
 */
export function subscribe(
  onEvent: (event: JobEvent) => void,
  onOpen: (isReopen: boolean) => void,
): () => void {
  let hasOpened = false;
  const socket = new ReconnectingWebSocket('/api/events');
  socket.onmessage = (message) => onEvent(JSON.parse(message.data as string) as JobEvent);
  socket.onopen = () => {
    onOpen(hasOpened);
    hasOpened = true;
  };
  return () => socket.close();
}
