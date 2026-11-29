import { z } from 'zod';
import { APPLY_FORM_LIMITS } from '@postingwatch/core/apply-questions';
import type { AtsBoard as CoreAtsBoard } from '@postingwatch/core/ats-boards';
import type { ModelOutage as CoreModelOutage } from '@postingwatch/core/model-health';
import { apiKey, BLOCK_LIST_KEYS, list, settings } from '@postingwatch/core/settings-schema';
import {
  assertSameShape,
  BOT_WALL_KINDS,
  GHOST_SIGNALS,
  GHOST_VERDICT,
  JOB_STATUS,
  MODEL_SAYS,
} from '@postingwatch/core/types';
import type {
  GhostAssessment as CoreGhostAssessment,
  JobFacts as CoreJobFacts,
} from '@postingwatch/core/types';
import { WORK_TYPES } from '@postingwatch/core/work-types';
import type {
  ChannelReport as FetcherChannelReport,
  DiscoveryProgress as FetcherDiscoveryProgress,
} from '@postingwatch/fetcher/telegram-discovery';

/**
 * The API's surface, once: the server validates requests against these
 * schemas, and the fetcher and the dashboard import the inferred types.
 */

export const jobStatus = z.enum(JOB_STATUS);

const httpUrl = z.string().regex(/^https?:\/\//, 'must be an http(s) URL');
const workType = z.enum(WORK_TYPES);

// The fetcher clamps a form to these first, so a long consent text never costs the posting.
const applyQuestion = z.object({
  label: z.string().min(1).max(APPLY_FORM_LIMITS.labelChars),
  isRequired: z.boolean(),
  options: z
    .array(z.string().max(APPLY_FORM_LIMITS.optionChars))
    .max(APPLY_FORM_LIMITS.options)
    .optional(),
});

/** What core's JobFacts says, as the wire accepts it; `SameShape` below holds the two together. */
export const jobFacts = z.object({
  url: httpUrl,
  resolvedUrl: httpUrl.optional(),
  site: z.string().min(1),
  handler: z.string().optional(),
  title: z.string().optional(),
  company: z.string().optional(),
  posted: z.string().optional(),
  description: z.string().optional(),
  text: z.string(),
  location: z.string().optional(),
  workTypes: z.array(workType).min(1).max(3).optional(),
  workTypeSkipUnknown: z.boolean().optional(),
  applyQuestions: z.array(applyQuestion).max(APPLY_FORM_LIMITS.questions).optional(),
  skipReason: z.string().optional(),
  skipClassification: z.boolean().optional(),
  botWall: z.enum(BOT_WALL_KINDS).optional(),
  networkIdleTimedOut: z.boolean().optional(),
});
assertSameShape<z.infer<typeof jobFacts>, CoreJobFacts>(true);

export const linksRequest = z.object({ urls: z.array(z.string()).max(10_000) });
export const linksResponse = z.object({ unseen: z.array(z.string()) });
/** Pages read as listings; the link check skips each until LIST_PAGE_RECHECK_DAYS after its read. */
export const listPagesRequest = z.object({ urls: z.array(httpUrl).max(10_000) });

/** A blocked site, as the fetcher reports it at the end of a run. */
export const siteWall = z.object({
  site: z.string().min(1),
  url: z.string().default(''),
  authRequired: z.boolean().optional(),
  botBlocked: z.boolean().optional(),
  landedUrl: z.string().optional(),
});

/** Whether a fetch run is in flight. The digest waits on it, so a slow site
 *  cannot let the quiet window expire mid-session. */
export const fetchStateRequest = z.object({
  active: z.boolean(),
  walls: z.array(siteWall).max(500).default([]),
  /** When the run was launched (epoch ms). A model outage that began later outlives its report;
   *  a report without one reads as a run launched now. */
  startedAt: z.number().int().positive().optional(),
});

/** Where the API hands the run it spawns its launch time, which the run's reports carry back. */
export const RUN_STARTED_AT_ENV = 'POSTINGWATCH_RUN_STARTED_AT';

/** How a run ended, as the API settles it — not as an exit code is read. */
export const RUN_OUTCOMES = ['running', 'finished', 'stopped', 'failed'] as const;
export const runOutcome = z.enum(RUN_OUTCOMES);

/** The dashboard's run control: one fetch run, its state and its log. */
export const fetchRunQuery = z.object({
  /** The run the cursor belongs to; a cursor from any other run is read as 0. */
  runId: z.coerce.number().int().positive().optional(),
  /** Log cursor: the caller already holds every line before this index. */
  since: z.coerce.number().int().nonnegative().default(0),
});

export const fetchRunState = z.object({
  /** The run these lines belong to. Null before the first has ever started. */
  runId: z.number().int().nullable(),
  outcome: runOutcome.nullable(),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  /** The process's own code, whatever the outcome; `outcome` says how to read it. */
  exitCode: z.number().nullable(),
  /** Index of `lines[0]` within this run, past `since` when its start was shed. */
  from: z.number().int(),
  lines: z.array(z.string()),
});

/** The API's own fetch runs, which the dashboard's play/pause button arms. */
export const fetchSchedule = z.object({
  everyMinutes: z.number().int(),
  enabled: z.boolean(),
  /** The pending tick; null while paused. */
  nextRunAt: z.number().nullable(),
});

/** What the browser container needs from this machine, one row per thing checked. */
export const containerCheck = z.object({
  id: z.enum(['platform', 'docker-cli', 'docker-daemon', 'gpu', 'disk', 'uid']),
  /** warn does not stop a build; missing does. */
  status: z.enum(['ok', 'warn', 'missing']),
  title: z.string(),
  /** What was found, e.g. the error docker printed. */
  detail: z.string().nullable(),
  /** How to fix it, for a person: steps and commands, one per line. Null when ok. */
  fix: z.string().nullable(),
});

/** GET /api/browser-container: whether the image can be built, and how its build went. */
export const browserContainerStatus = z.object({
  mode: settings.shape.browserContainer,
  state: z.enum(['off', 'checking', 'missing', 'building', 'ready', 'failed']),
  checks: z.array(containerCheck),
  /** Everything missing, as one prompt to paste into an AI coding agent. Null unless state is missing. */
  agentPrompt: z.string().nullable(),
  /** The last lines of the build's output, oldest first. */
  log: z.array(z.string()),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  /** Why the build failed. Null unless state is failed. */
  error: z.string().nullable(),
});

export const fetchScheduleUpdate = z.object({
  everyMinutes: settings.shape.fetchEveryMinutes,
  enabled: z.boolean(),
});

export const atsBoard = z.object({
  provider: z.string().min(1),
  token: z.string().min(1),
  lastPolledAt: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  etag: z.string().nullable(),
});
assertSameShape<z.infer<typeof atsBoard>, CoreAtsBoard>(true);
export const atsBoardKey = atsBoard.pick({ provider: true, token: true });
/** Boards a fetch discovered; those already on record are left as they are. */
export const registerBoardsRequest = z.object({ boards: z.array(atsBoardKey).max(10_000) });
export const registerBoardsResponse = z.object({ added: z.number().int() });
/** How a fetch's reads went; each record replaces the board's. */
export const recordPollsRequest = z.object({ boards: z.array(atsBoard).max(10_000) });

export const ghostAssessment = z.object({
  verdict: z.enum(GHOST_VERDICT),
  signals: z.array(
    z.object({
      id: z.enum(GHOST_SIGNALS),
      detail: z.string().optional(),
      /** How many times the evidence came, when more than once. */
      count: z.number().int().min(2).optional(),
      /** The jobs the evidence names: a sibling's other listings. */
      jobs: z.array(z.object({ id: z.number().int(), title: z.string() })).optional(),
      /** The model's answer; only a ghost answer weighs. */
      says: z.enum(MODEL_SAYS).optional(),
    }),
  ),
});
assertSameShape<z.infer<typeof ghostAssessment>, CoreGhostAssessment>(true);

/** The second look: the fetcher reads notified postings of a site again for a closure. */
export const recheckQuery = z.object({ site: z.string().min(1) });
export const recheckCandidate = z.object({ id: z.number().int(), url: z.string() });
/** What a second look at one posting found. */
export const recheckResult = z.object({ closed: z.boolean() });
export const jobIdParams = z.object({ id: z.coerce.number().int().positive() });

/** The skip reason a closed posting carries, which the API reads as a look that found it closed. */
export { CLOSED_SKIP_REASON } from '@postingwatch/core/types';

/** The ghost verdict needs no model, so it comes back with the submission itself. */
export const submitResult = z.discriminatedUnion('status', [
  z.object({ status: z.literal('queued'), id: z.number().int(), ghost: ghostAssessment }),
  z.object({
    status: z.literal('known'),
    id: z.number().int().nullable(),
    ghost: ghostAssessment.nullable(),
    /** The job's status after the look: a later reader's work types can drop a settled job. */
    jobStatus: jobStatus.nullable(),
  }),
]);

export const job = z.object({
  id: z.number().int(),
  status: jobStatus,
  reason: z.string().nullable(),
  site: z.string(),
  url: z.string(),
  /** Every address on record for the job: listed, landed on, or merged in. */
  urls: z.array(z.string()),
  title: z.string().nullable(),
  company: z.string().nullable(),
  posted: z.string().nullable(),
  /** Places a 'geo' job is limited to. */
  locations: z.array(z.string()).nullable(),
  createdAt: z.number(),
  classifiedAt: z.number().nullable(),
  /** Null until the API's start-up pass reaches a row from before the check. */
  ghost: ghostAssessment.nullable(),
});

/** What Block adds to a list, and the entries Unblock removes; empty when nothing blocks it. */
const blockReading = z.object({ entry: z.string(), blockedBy: z.array(z.string()) });

/** How each block list reads a job, by core's matchers and the server's city list (block-readings.ts). */
export const jobBlockReadings = z.object({
  company: blockReading.nullable(),
  website: blockReading.nullable(),
  places: z.array(blockReading.extend({ text: z.string() })),
});

/** A job's page: the row the list shows, the facts it was submitted with, and how the block lists read it. */
export const jobDetail = job.extend({ facts: jobFacts, blocks: jobBlockReadings });

/** One block list edited on the server, read and written in one step, so a stale tab drops no entry. */
export const settingsListEdit = z.object({
  key: z.enum(BLOCK_LIST_KEYS),
  add: list,
  remove: list,
});

const asList = (v: unknown): unknown[] => {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
};

/** `status` repeats (`?status=pending&status=processing`); numbers arrive as strings. */
export const jobsQuery = z.object({
  status: z.preprocess(asList, z.array(jobStatus)),
  /** `?ghost=1`: likely ghosts only. A flag: `true` or `0` is a 400 rather than a guess. */
  ghost: z
    .literal('1')
    .optional()
    .transform((flag) => flag === '1'),
  q: z.string().trim().max(200).optional(),
  /** Only jobs created in the last N days: MAX_AGE_DAYS when omitted, everything for 0. */
  days: z.coerce.number().int().nonnegative().optional(),
  /** Page cursor: only jobs older than this id. */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const jobsPage = z.object({ items: z.array(job), next: z.number().int().nullable() });

export const jobCountsQuery = jobsQuery.pick({ q: true, days: true });

/** The site-health report's window: the same `days` the job list takes. */
export const siteHealthQuery = jobsQuery.pick({ days: true });

const count = z.number().int();

/** How many jobs of each status the window and the search hold: the tab labels. */
export const jobCounts = z.object({
  pending: count,
  processing: count,
  passed: count,
  dropped: count,
  geo: count,
  failed: count,
  /** Not a status: each of these is counted under its own status as well. */
  ghost: count,
});

/** What `/api/events` streams: a job's current row, that a job merged into another,
 *  or that the model went down or came back, which `/api/health` reports. */
export const jobEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('upsert'), job }),
  z.object({ type: z.literal('remove'), id: z.number().int() }),
  z.object({ type: z.literal('model') }),
]);

/** The editable settings, re-exported so the dashboard keeps one import. From
 *  settings-schema, never settings: that one reaches core's runtime graph. */
export {
  SECRET_KEYS,
  searchDraft,
  settings,
  settingsUpdate,
  settingsView,
  type SearchDraft,
  type SecretKey,
  type Settings,
  type SettingsUpdate,
  type SettingsView,
} from '@postingwatch/core/settings-schema';

/** The setup wizard's description of the search, drafted into settings by the model. */
// ── The PostingWatch browser: a walled board opened for a login by hand ───────────

/** The site as site health names it, the hostname of a configured job site. */
export const openBrowserRequest = z.object({ site: z.string().min(1) });
export const openedBrowser = z.object({ url: z.string() });
export type OpenBrowserRequest = z.infer<typeof openBrowserRequest>;
export type OpenedBrowser = z.infer<typeof openedBrowser>;

// ── Telegram channels: discovery for the settings form ──────────────────────────

export const channelReport = z.object({
  channel: z.string(),
  title: z.string(),
  subscribers: z.number().nullable(),
  lastPostDays: z.number(),
  postsPerWeek: z.number(),
  matchingPerWeek: z.number(),
  language: z.string().nullable(),
});
assertSameShape<z.infer<typeof channelReport>, FetcherChannelReport>(true);

const discoveryProgress = z.object({
  step: z.enum(['search', 'read']),
  done: z.number().int(),
  total: z.number().int(),
});
assertSameShape<z.infer<typeof discoveryProgress>, FetcherDiscoveryProgress>(true);

/** A finished run leaves `idle`, its channels stored; a failed one says why until the next. */
export const telegramDiscovery = z.discriminatedUnion('state', [
  z.object({ state: z.literal('idle') }),
  z.object({
    state: z.literal('running'),
    startedAt: z.number(),
    progress: discoveryProgress.nullable(),
  }),
  z.object({ state: z.literal('failed'), error: z.string() }),
]);

/** What a discovery run leaves in `data/telegram-channels.json`. */
export const storedDiscovery = z.object({
  discoveredAt: z.number(),
  channels: z.array(channelReport),
});

/** The run's state and the channels the last run scored, best first. */
export const telegramChannels = storedDiscovery.extend({
  discovery: telegramDiscovery,
  discoveredAt: z.number().nullable(),
});

export type ChannelReport = z.infer<typeof channelReport>;
export type TelegramDiscovery = z.infer<typeof telegramDiscovery>;
export type StoredDiscovery = z.infer<typeof storedDiscovery>;
export type TelegramChannels = z.infer<typeof telegramChannels>;

export const searchBriefRequest = z.object({
  brief: z.string().trim().min(20).max(5000),
});

/** The extension's question: how the city list, which it cannot carry, reads each card's place. */
export const placesRequest = settings
  .pick({ allowedLocations: true, excludedLocations: true })
  .extend({ places: z.array(z.string().max(500)).max(500) });
export const placeVerdicts = z.object({
  place: z.string(),
  allowed: z.enum(['allowed', 'not-allowed', 'uncertain']),
  excluded: z.enum(['excluded', 'not-excluded', 'uncertain']),
});
export const placesResponse = z.object({ verdicts: z.array(placeVerdicts) });

/** What the settings form suggests: values it did not invent, so a typo is a
 *  choice rather than a silent mismatch against what the classifier detects. */
export const settingsOptions = z.object({
  languages: z.array(z.string()),
  locations: z.array(z.string()),
  companies: z.array(z.string()),
});
export type SettingsOptions = z.infer<typeof settingsOptions>;

/** The monitors SEARCH_MONITOR can name, read from xrandr; `note` says why the list is empty
 *  or why the setting does nothing on this machine. */
export const monitorList = z.object({
  monitors: z.array(
    z.object({
      index: z.number().int(),
      name: z.string(),
      width: z.number().int(),
      height: z.number().int(),
      x: z.number().int(),
      y: z.number().int(),
    }),
  ),
  note: z.string().nullable(),
});
export type MonitorList = z.infer<typeof monitorList>;

export const degradedSite = z.object({
  site: z.string(),
  zeroRuns: z.number().int(),
  reason: z.enum(['no-job-links', 'empty-page']),
  zeroSince: z.string().optional(),
  lastJobLinksAt: z.string().optional(),
  lastLinks: z.number().int().optional(),
});

/** Jobs in a row got no answer from the model: the fetch run was stopped and the
 *  queue holds until the next run. */
export const modelOutage = z.object({
  since: z.number(),
  jobs: z.number().int(),
  lastError: z.string().nullable(),
});
assertSameShape<z.infer<typeof modelOutage>, CoreModelOutage>(true);

/** The Settings button: one tiny request to a model, with a key typed in the form or the stored one. */
export const modelTestRequest = z.object({
  model: z.string().trim().min(1).max(200),
  apiKey: apiKey.optional(),
});

export const modelTestResult = z.object({
  ok: z.boolean(),
  ms: z.number(),
  error: z.string().optional(),
});

/** `/api/health` while the store's upkeep runs at start: the server is up, every other route answers 503. */
export const startingHealth = z.object({ ok: z.literal(true), starting: z.literal(true) });

export const health = z.object({
  ok: z.literal(true),
  starting: z.literal(false),
  degraded: z.array(degradedSite),
  threshold: z.number().int(),
  /** The job list's default window, in days; 0 means no window. */
  maxAgeDays: z.number().int().nonnegative(),
  modelOutage: modelOutage.nullable(),
  /** The model is in use and no key is stored: the dashboard opens the setup wizard. */
  needsSetup: z.boolean(),
});

export type JobStatus = z.infer<typeof jobStatus>;
export type JobFacts = z.infer<typeof jobFacts>;
export type LinksRequest = z.infer<typeof linksRequest>;
export type LinksResponse = z.infer<typeof linksResponse>;
export type ListPagesRequest = z.infer<typeof listPagesRequest>;
export type SiteWall = z.infer<typeof siteWall>;
export type FetchStateRequest = z.infer<typeof fetchStateRequest>;
export type RunOutcome = z.infer<typeof runOutcome>;
export type FetchRunQuery = z.infer<typeof fetchRunQuery>;
export type FetchRunState = z.infer<typeof fetchRunState>;
export type FetchSchedule = z.infer<typeof fetchSchedule>;
export type FetchScheduleUpdate = z.infer<typeof fetchScheduleUpdate>;
export type ContainerCheck = z.infer<typeof containerCheck>;
export type BrowserContainerStatus = z.infer<typeof browserContainerStatus>;
export type AtsBoard = z.infer<typeof atsBoard>;
export type AtsBoardKey = z.infer<typeof atsBoardKey>;
export type RegisterBoardsRequest = z.infer<typeof registerBoardsRequest>;
export type RegisterBoardsResponse = z.infer<typeof registerBoardsResponse>;
export type RecordPollsRequest = z.infer<typeof recordPollsRequest>;
export type GhostAssessment = z.infer<typeof ghostAssessment>;
export type RecheckQuery = z.infer<typeof recheckQuery>;
export type RecheckCandidate = z.infer<typeof recheckCandidate>;
export type RecheckResult = z.infer<typeof recheckResult>;
export type SubmitResult = z.infer<typeof submitResult>;
export type Job = z.infer<typeof job>;
export type JobDetail = z.infer<typeof jobDetail>;
export type JobBlockReadings = z.infer<typeof jobBlockReadings>;
export type SettingsListEdit = z.infer<typeof settingsListEdit>;
export type JobsQuery = z.infer<typeof jobsQuery>;
export type JobsPage = z.infer<typeof jobsPage>;
export type JobCountsQuery = z.infer<typeof jobCountsQuery>;
export type SiteHealthQuery = z.infer<typeof siteHealthQuery>;
export type JobCounts = z.infer<typeof jobCounts>;
export type JobEvent = z.infer<typeof jobEvent>;
export type DegradedSite = z.infer<typeof degradedSite>;
export type Health = z.infer<typeof health>;
export type StartingHealth = z.infer<typeof startingHealth>;
export type HealthAnswer = Health | StartingHealth;
export type ModelOutage = z.infer<typeof modelOutage>;
export type ModelTestRequest = z.infer<typeof modelTestRequest>;
export type ModelTestResult = z.infer<typeof modelTestResult>;
export type SearchBriefRequest = z.infer<typeof searchBriefRequest>;
export type PlacesRequest = z.infer<typeof placesRequest>;
export type PlaceVerdicts = z.infer<typeof placeVerdicts>;
export type PlacesResponse = z.infer<typeof placesResponse>;

/** What `/api/site-health` answers, typed off core so the dashboard keeps one import. */
export type { JobSignals } from '@postingwatch/core/health/parse-quality';
export type { PageKind } from '@postingwatch/core/health/page-kind';
export type { ListingWall, SiteHealth } from '@postingwatch/core/health/site-health';
export type { SampleKind, SiteReport } from '@postingwatch/core/health/site-report';
export type { SiteProblem } from '@postingwatch/core/health/site-problems';

/** What `/api/handler-health` answers. */
export type {
  FieldDrift,
  HandlerDrift,
  ParsedField,
} from '@postingwatch/core/health/handler-health';
