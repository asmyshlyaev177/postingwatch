import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';
import type { ZodError, ZodType } from 'zod';
import { config, repoRoot } from '@postingwatch/core/config';
import { listBoards, recordPolls, registerBoards } from '@postingwatch/core/ats-boards';
import { log } from '@postingwatch/core/debug';
import { checkGhostByModel, listRecheckCandidates, recordRecheck } from '@postingwatch/core/ghost';
import {
  countJobs,
  filterLinks,
  getJobDetail,
  listJobs,
  releaseLinkClaims,
  sinceOfDays,
  submitJob,
} from '@postingwatch/core/jobs';
import { readHealth } from '@postingwatch/core/health/api-health';
import { cityReadings } from '@postingwatch/core/location/cities';
import { placeVerdicts } from '@postingwatch/core/location/place-verdicts';
import { editBlockList, readJobBlocks } from '@postingwatch/core/block-readings';
import { listMonitors } from '@postingwatch/core/monitors';
import { testModelConnection } from '@postingwatch/core/llm';
import { draftSearchSettings } from '@postingwatch/core/search-brief';
import { driftedHandlers, loadHandlerHealth } from '@postingwatch/core/health/handler-health';
import { siteReport } from '@postingwatch/core/health/site-report';
import {
  readOptions,
  readSettings,
  reloadSettings,
  SecretDestinationError,
  settingsUpdate,
  writeSettings,
} from '@postingwatch/core/settings';
import { knownUrls, recordListPages } from '@postingwatch/core/urls';
import {
  fetchRunQuery,
  fetchScheduleUpdate,
  fetchStateRequest,
  jobCountsQuery,
  jobFacts,
  jobIdParams,
  jobsQuery,
  linksRequest,
  listPagesRequest,
  modelTestRequest,
  openBrowserRequest,
  placesRequest,
  searchBriefRequest,
  settingsListEdit,
  recheckQuery,
  recheckResult,
  recordPollsRequest,
  registerBoardsRequest,
  siteHealthQuery,
} from './contract.js';
import type { BrowserContainerStatus, MonitorList, OpenedBrowser } from './contract.js';
import {
  getBrowserContainerStatus,
  readBrowserContainerStatus,
  startBrowserContainer,
  startBrowserContainerRefresh,
} from './container-build.js';
import { readFetchRun, startFetchRun, stopFetchRun } from './fetch-run.js';
import type { RunResult } from './fetch-run.js';
import { armFetchSchedule, readFetchSchedule } from './fetch-schedule.js';
import { configuredSiteFrontPage, openSiteBrowser } from './site-browser.js';
import { createLiveUpdates } from './live.js';
import { readTelegramChannels, startTelegramDiscovery } from './telegram-channels.js';
import type { LiveUpdates } from './live.js';
import type {
  AtsBoard,
  GhostAssessment,
  FetchRunState,
  FetchSchedule,
  FetchStateRequest,
  HandlerDrift,
  Health,
  JobCounts,
  JobDetail,
  JobsPage,
  LinksResponse,
  ModelTestResult,
  SearchDraft,
  PlacesResponse,
  RecheckCandidate,
  RegisterBoardsResponse,
  SettingsOptions,
  SettingsView,
  SiteReport,
  StartingHealth,
  SubmitResult,
  TelegramChannels,
} from './contract.js';

const STATIC_DIR = path.join(repoRoot, 'packages', 'dashboard', 'dist');

/** The list's default window, read off the settings at each request so a PATCH counts. */
const sinceOf = (days: number | undefined): number | undefined =>
  sinceOfDays(days, config.maxAgeDays);

// The dashboard is same-origin; a page on any other site must not be able to
// queue jobs or spend LLM calls.
const EXTENSION_ORIGIN = /^(chrome|moz|safari-web)-extension:\/\//;

export interface ServerHooks {
  /** A job was queued: wake the worker, tell the dashboards. */
  onQueued?: (id: number) => void;
  /** Any submission, verdict included: a `known` queues nothing, and is still a source at work. */
  onSubmitted?: () => void;
  /** A fetch run started or ended. The digest holds while one is in flight. */
  onFetchState?: (state: FetchStateRequest) => void;
  /** A second look at a job was recorded: its row may read differently now. */
  onRechecked?: (id: number) => void;
}

const describeIssues = (error: ZodError): string =>
  error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');

/** Bad input is the caller's fault: a 400 naming each issue, and null for the handler to stop on. */
function parse<T>(schema: ZodType<T>, value: unknown, res: Response): T | null {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  res.status(400).json({ error: describeIssues(result.error) });
  return null;
}

/**
 * A cross-site page can POST without a preflight, but not with this content-type,
 * and the CORS block answers no preflight it sends.
 */
function requireJson(req: Request, res: Response): boolean {
  if (req.headers['content-type']?.toLowerCase().startsWith('application/json')) return true;
  res.status(415).json({ error: 'expected content-type: application/json' });
  return false;
}

export type App = express.Express &
  LiveUpdates & {
    /** Starts a run as the Run button does; the schedule's tick calls it too. */
    startFetchRun: () => RunResult;
    /** The store is ready: every route answers from now on. */
    finishStarting: () => void;
  };

const STARTING_HEALTH: StartingHealth = { ok: true, starting: true };

export function createApp(hooks: ServerHooks = {}, options: { isStarting?: boolean } = {}): App {
  let isStarting = options.isStarting ?? false;
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && EXTENSION_ORIGIN.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // Until the store is ready only the health check and the dashboard answer: every other route
  // reads the store, which the vacuum child holds while the API starts.
  app.use('/api', (req, res, next) => {
    if (!isStarting) return next();
    if (req.path === '/health') return void res.json(STARTING_HEALTH);
    res.status(503).json({ error: 'PostingWatch is starting; try again in a moment' });
  });

  app.get('/api/health', (_req, res) => {
    const body: Health = { ...readHealth(), starting: false };
    res.json(body);
  });

  // ── Intake: the fetcher's link checks and submissions, the extension's one-offs

  app.post('/api/links', (req, res) => {
    const body = parse(linksRequest, req.body, res);
    if (!body) return;
    const verdicts: LinksResponse = filterLinks(body.urls);
    res.json(verdicts);
  });

  app.post('/api/jobs', (req, res) => {
    const facts = parse(jobFacts, req.body, res);
    if (!facts) return;
    const result: SubmitResult = submitJob(facts);
    hooks.onSubmitted?.();
    if (result.status === 'queued') hooks.onQueued?.(result.id);
    // A later reader's work types may have filled or dropped the job: its row may read differently.
    else if (result.id !== null) hooks.onRechecked?.(result.id);
    res.status(202).json(result);
  });

  const reportFetchState = (state: FetchStateRequest): void => {
    // Held six hours, a link over one run's cap was skipped by every run after it
    // for as long (e2e, 2026-09-23), where the next fetch should take it.
    if (!state.active) releaseLinkClaims();
    hooks.onFetchState?.(state);
  };

  // A stopped run is killed before it can report its end, which would hold its links six hours.
  const startReportedRun = (): RunResult =>
    startFetchRun(() => reportFetchState({ active: false, walls: [] }));

  app.post('/api/fetch/state', (req, res) => {
    const body = parse(fetchStateRequest, req.body, res);
    if (!body) return;
    reportFetchState(body);
    res.status(204).end();
  });

  app.get('/api/urls', (_req, res) => {
    res.json(knownUrls());
  });

  app.post('/api/list-pages', (req, res) => {
    const body = parse(listPagesRequest, req.body, res);
    if (!body) return;
    recordListPages(body.urls);
    res.status(204).end();
  });

  // ── The second look: the fetcher reads notified postings again for a closure ─

  app.get('/api/rechecks', (req, res) => {
    const query = parse(recheckQuery, req.query, res);
    if (!query) return;
    const candidates: RecheckCandidate[] = listRecheckCandidates(query.site);
    res.json(candidates);
  });

  app.post('/api/jobs/:id/recheck', (req, res) => {
    const params = parse(jobIdParams, req.params, res);
    if (!params) return;
    const body = parse(recheckResult, req.body, res);
    if (!body) return;
    if (!recordRecheck(params.id, body.closed)) {
      res.status(404).json({ error: `no job ${params.id}` });
      return;
    }
    hooks.onRechecked?.(params.id);
    res.status(204).end();
  });

  // One model call per press, so JSON only like the connection test: it spends money.
  app.post('/api/jobs/:id/ghost-check', async (req, res) => {
    if (!requireJson(req, res)) return;
    const params = parse(jobIdParams, req.params, res);
    if (!params) return;
    let ghost: GhostAssessment | null;
    try {
      ghost = await checkGhostByModel(params.id);
    } catch (err) {
      // The model, not the request: a refusal, a timeout, or an answer that was not a verdict.
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (!ghost) {
      res.status(404).json({ error: `no job ${params.id}` });
      return;
    }
    hooks.onRechecked?.(params.id);
    res.json(ghost);
  });

  // ── The run control: the dashboard starting and stopping a fetch run ──────

  app.get('/api/fetch/run', (req, res) => {
    const query = parse(fetchRunQuery, req.query, res);
    if (!query) return;
    const state: FetchRunState = readFetchRun(query);
    res.json(state);
  });

  app.post('/api/fetch/run', (req, res) => {
    if (!requireJson(req, res)) return;
    const query = parse(fetchRunQuery, req.query, res);
    if (!query) return;
    const result = startReportedRun();
    if (!result.ok) {
      res.status(409).json({ error: result.error });
      return;
    }
    const state: FetchRunState = readFetchRun(query);
    res.status(202).json(state);
  });

  // DELETE is never a simple request, so the preflight the CORS block refuses
  // is this one's guard.
  app.delete('/api/fetch/run', (req, res) => {
    const query = parse(fetchRunQuery, req.query, res);
    if (!query) return;
    const result = stopFetchRun();
    if (!result.ok) {
      res.status(409).json({ error: result.error });
      return;
    }
    const state: FetchRunState = readFetchRun(query);
    res.status(202).json(state);
  });

  app.get('/api/fetch/schedule', (_req, res) => {
    const body: FetchSchedule = readFetchSchedule();
    res.json(body);
  });

  // JSON only, as the run control: an armed schedule starts paid runs.
  app.put('/api/fetch/schedule', (req, res) => {
    if (!requireJson(req, res)) return;
    const body = parse(fetchScheduleUpdate, req.body, res);
    if (!body) return;
    try {
      writeSettings({ fetchEveryMinutes: body.everyMinutes, fetchScheduleEnabled: body.enabled });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const schedule: FetchSchedule = armFetchSchedule(startReportedRun);
    res.json(schedule);
  });

  // ── The PostingWatch browser: a walled board, opened for a login by hand ────────

  // JSON only, as the run control: the profile holds every board login, so no cross-site page
  // may open a page in it. Only a configured board can be opened, for the same reason.
  app.post('/api/browser', (req, res) => {
    if (!requireJson(req, res)) return;
    const body = parse(openBrowserRequest, req.body, res);
    if (!body) return;
    const url = configuredSiteFrontPage(body.site);
    if (!url) {
      res.status(404).json({ error: `no job site on ${body.site}` });
      return;
    }
    openSiteBrowser(url);
    const opened: OpenedBrowser = { url };
    res.status(202).json(opened);
  });

  // ── The browser container: the machine's check and the image build ────────

  app.get('/api/browser-container', (_req, res) => {
    const body: BrowserContainerStatus = readBrowserContainerStatus();
    res.json(body);
  });

  const CONTAINER_OFF_ERROR = 'The browser container is off; pick a GPU in Settings first.';

  // JSON only, like the run control: a first build downloads ~5 GB.
  app.post('/api/browser-container/build', (req, res) => {
    if (!requireJson(req, res)) return;
    if (config.browserContainer === 'off') {
      res.status(400).json({ error: CONTAINER_OFF_ERROR });
      return;
    }
    startBrowserContainerRefresh();
    const body: BrowserContainerStatus = getBrowserContainerStatus();
    res.status(202).json(body);
  });

  // Answers once neko does, so the tab the dashboard opens next finds the view, not a refused port.
  app.post('/api/browser-container/start', async (req, res) => {
    if (!requireJson(req, res)) return;
    if (config.browserContainer === 'off') {
      res.status(400).json({ error: CONTAINER_OFF_ERROR });
      return;
    }
    // As the status route reads it: a mode set by hand in settings.jsonc has no check run yet.
    const { state } = readBrowserContainerStatus();
    if (state !== 'ready') {
      res.status(409).json({ error: `The browser image is not ready yet (${state}).` });
      return;
    }
    try {
      await startBrowserContainer();
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ── The ATS board registry: the fetcher's, kept here so it outlives the URL record

  app.get('/api/ats/boards', (_req, res) => {
    const boards: AtsBoard[] = listBoards();
    res.json(boards);
  });

  app.post('/api/ats/boards', (req, res) => {
    const body = parse(registerBoardsRequest, req.body, res);
    if (!body) return;
    const result: RegisterBoardsResponse = { added: registerBoards(body.boards) };
    res.json(result);
  });

  app.put('/api/ats/boards', (req, res) => {
    const body = parse(recordPollsRequest, req.body, res);
    if (!body) return;
    recordPolls(body.boards);
    res.sendStatus(204);
  });

  // ── Read side: the dashboard ───────────────────────────────────────────────

  app.get('/api/jobs', (req, res) => {
    const query = parse(jobsQuery, req.query, res);
    if (!query) return;
    const { days, ...rest } = query;
    const page: JobsPage = listJobs({ ...rest, since: sinceOf(days) });
    res.json(page);
  });

  app.get('/api/jobs/counts', (req, res) => {
    const query = parse(jobCountsQuery, req.query, res);
    if (!query) return;
    const counts: JobCounts = countJobs({ q: query.q, since: sinceOf(query.days) });
    res.json(counts);
  });

  // After /api/jobs/counts: registered first, it would read `counts` as an id and answer 400.
  app.get('/api/jobs/:id', (req, res) => {
    const params = parse(jobIdParams, req.params, res);
    if (!params) return;
    const view = getJobDetail(params.id);
    if (!view) {
      res.status(404).json({ error: `no job ${params.id}` });
      return;
    }
    // Typed by the contract, so core's readings must keep the shape the dashboard reads.
    const detail: JobDetail = { ...view, blocks: readJobBlocks(view, config, cityReadings) };
    res.json(detail);
  });

  // Every site the window or site-health.json knows, problems first; the
  // thresholds are core's, so the dashboard shows a verdict it never computes.
  app.get('/api/site-health', (req, res) => {
    const query = parse(siteHealthQuery, req.query, res);
    if (!query) return;
    const report: SiteReport[] = siteReport(sinceOf(query.days) ?? 0);
    res.json(report);
  });

  // Handlers whose fields stopped parsing. The fetcher writes the streaks at each run's
  // end and core decides what counts as drift, so the dashboard only names it.
  app.get('/api/handler-health', (_req, res) => {
    const report: HandlerDrift[] = driftedHandlers(loadHandlerHealth());
    res.json(report);
  });

  // ── Places: the extension's covers ──────────────────────────────────────────

  // The city list costs 53 MB of heap, more than a LinkedIn tab should carry, so the extension
  // asks how it reads each card's place, against the lists its covers already go by.
  app.post('/api/places', (req, res) => {
    const body = parse(placesRequest, req.body, res);
    if (!body) return;
    const answer: PlacesResponse = {
      verdicts: placeVerdicts(body.places, body.allowedLocations, body.excludedLocations),
    };
    res.json(answer);
  });

  // ── Settings ───────────────────────────────────────────────────────────────

  // Suggestions for the settings form, so a value it offers is one the
  // classifier can actually match.
  app.get('/api/options', (_req, res) => {
    const body: SettingsOptions = readOptions();
    res.json(body);
  });

  // The Identify monitors button beside the Monitor setting.
  app.get('/api/monitors', (_req, res) => {
    const body: MonitorList = listMonitors();
    res.json(body);
  });

  // A press spends a fraction of a cent, so another site's page must not be able to make one.
  app.post('/api/settings/test-model', async (req, res) => {
    if (!requireJson(req, res)) return;
    const body = parse(modelTestRequest, req.body, res);
    if (!body) return;
    const result: ModelTestResult = await testModelConnection(body.model, body.apiKey || undefined);
    res.json(result);
  });

  // One model call per press, so the same guard as the connection test. Nothing is saved:
  // the wizard shows the draft and sends what is kept as a settings update.
  app.post('/api/settings/draft', async (req, res) => {
    if (!requireJson(req, res)) return;
    const body = parse(searchBriefRequest, req.body, res);
    if (!body) return;
    try {
      const draft: SearchDraft = await draftSearchSettings(body.brief);
      res.json(draft);
    } catch (err) {
      // The model, not the request: a refusal, a timeout, or an answer that was not settings.
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/settings', (_req, res) => {
    // A form seeded from a copy older than the file would write that copy back on save.
    reloadSettings();
    const body: SettingsView = readSettings();
    res.json(body);
  });

  // Block and Unblock on a job's page: the server reads the list and writes it in one step.
  app.post('/api/settings/lists', (req, res) => {
    const body = parse(settingsListEdit, req.body, res);
    if (!body) return;
    try {
      // A hand edit to the file counts, as it does for a form seeded by GET.
      reloadSettings();
      const next = editBlockList(readSettings()[body.key], body.add, body.remove);
      const saved: SettingsView = writeSettings({ [body.key]: next });
      res.json(saved);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/settings', (req, res) => {
    const body = parse(settingsUpdate, req.body, res);
    if (!body) return;
    const containerBefore = config.browserContainer;
    try {
      const saved: SettingsView = writeSettings(body);
      armFetchSchedule(startReportedRun);
      // Turning the container on is the moment to check the machine, not the first fetch.
      const containerNow = config.browserContainer;
      if (containerNow !== 'off' && containerNow !== containerBefore)
        startBrowserContainerRefresh();
      res.json(saved);
    } catch (err) {
      if (err instanceof SecretDestinationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      // The value was already validated above, so what is left is the file
      // itself — unwritable, or full. Nothing has been applied.
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ── Telegram channels: discovery for the settings form ──────────────────────

  app.get('/api/telegram/channels', (_req, res) => {
    const body: TelegramChannels = readTelegramChannels();
    res.json(body);
  });

  // JSON only, like the run control: a run sends hundreds of requests to lyzem and t.me.
  app.post('/api/telegram/discover', (req, res) => {
    if (!requireJson(req, res)) return;
    const result = startTelegramDiscovery();
    if (!result.ok) {
      res.status(409).json({ error: result.error });
      return;
    }
    const body: TelegramChannels = readTelegramChannels();
    res.status(202).json(body);
  });

  // ── The dashboard bundle, with SPA fallback ────────────────────────────────

  app.use(express.static(STATIC_DIR));
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    const index = path.join(STATIC_DIR, 'index.html');
    if (!fs.existsSync(index)) {
      res.status(503).type('text').send('Dashboard not built — run `pnpm dashboard`.');
      return;
    }
    res.sendFile(index);
  });

  app.use((err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
    log(`[api] ${err.message}`, 'error');
    res.status(500).json({ error: err.message });
  });

  // `/api/events` and `/api/fetch/log` are sockets: they reach the server as upgrades, not here.
  return Object.assign(app, createLiveUpdates(app), {
    startFetchRun: startReportedRun,
    finishStarting: () => {
      isStarting = false;
    },
  });
}
