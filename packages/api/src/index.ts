import { config } from '@postingwatch/core/config';
import { log, logEvent, startRun } from '@postingwatch/core/debug';
import {
  markFetchActive,
  markFetchIdle,
  scheduleDigest,
  stopDigest,
} from '@postingwatch/core/digest';
import * as fmt from '@postingwatch/core/log-formats';
import { clearModelOutage } from '@postingwatch/core/model-health';
import { startWorker } from '@postingwatch/core/queue';
import type { Worker } from '@postingwatch/core/queue';
import type { SiteResult } from '@postingwatch/core/types';
import { settledEvents, upsertEvents } from './events.js';
import { logToRun, stopFetchRun } from './fetch-run.js';
import { armFetchSchedule, stopFetchSchedule } from './fetch-schedule.js';
import { scheduleHousekeeping } from './housekeeping.js';
import { startBrowserContainerRefresh, stopBrowserContainerOnExit } from './container-build.js';
import { createApp } from './server.js';
import { stopSiteBrowsers } from './site-browser.js';
import { finishStartup, prepareStore } from './startup.js';
import type { SiteWall } from './contract.js';

/** The wire shape carries a site name; the notifier wants a whole SiteConfig. */
const toSiteResult = (wall: SiteWall): SiteResult => ({
  site: { key: wall.site, name: wall.site, url: wall.url, enabled: true },
  newEntries: [],
  authRequired: wall.authRequired,
  botBlocked: wall.botBlocked,
  landedUrl: wall.landedUrl,
});

// The model's failures happen here, not in the fetcher: copied into the run's log, the
// dashboard's Log shows them beside the postings they failed on.
const RUN_LOG_EVENTS: ReadonlySet<string> = new Set([
  fmt.queueNoModelAnswer.event,
  fmt.queueJobFailed.event,
  fmt.queueModelDown.event,
  fmt.queueLlmUnavailable.event,
]);
fmt.setLogEvent((event, fields, msg, level) => {
  logEvent(event, fields, msg, level);
  if (RUN_LOG_EVENTS.has(event)) logToRun(msg);
});
startRun(undefined, 'api');

await prepareStore();

// Set once the store is ready. Until then the API answers only its health and the dashboard, so no
// route reaches a hook that needs the worker sooner.
let services: { worker: Worker; housekeeping: ReturnType<typeof scheduleHousekeeping> } | null =
  null;
const starting = new AbortController();

/** A fetch run launched after the model went down is the go-ahead to try it again. */
function resumeAfterModelDown(runStartedAt: number | undefined): void {
  if (!clearModelOutage(runStartedAt)) return;
  services?.worker.kick();
  app.broadcast({ type: 'model' });
}

const app = createApp(
  {
    onQueued: (id) => {
      services?.worker.kick();
      for (const event of upsertEvents(id)) app.broadcast(event);
    },
    onSubmitted: () => scheduleDigest(),
    onRechecked: (id) => {
      for (const event of upsertEvents(id)) app.broadcast(event);
    },
    onFetchState: ({ active, walls, startedAt }) => {
      if (!active) {
        markFetchIdle(walls.map(toSiteResult));
        return;
      }
      markFetchActive();
      resumeAfterModelDown(startedAt);
    },
  },
  { isStarting: true },
);

const startWorkerForApp = (): Worker =>
  startWorker({
    onSettled: (job, outcome) => {
      for (const event of settledEvents(job, outcome)) app.broadcast(event);
      scheduleDigest();
    },
    // Every posting a run fetches now would only wait in the queue.
    onModelDown: (_outage, held) => {
      stopFetchRun('the AI model is not answering');
      for (const id of held) for (const event of upsertEvents(id)) app.broadcast(event);
      app.broadcast({ type: 'model' });
    },
  });

const address = `http://${config.api.host}:${config.api.port}`;

/** The store's upkeep, then everything that reads the store; the API answers in full after it. */
async function startServices(): Promise<void> {
  await finishStartup(starting.signal);
  if (starting.signal.aborted) return;
  services = { housekeeping: scheduleHousekeeping(), worker: startWorkerForApp() };
  // Passed jobs a crash left unnotified still go out.
  scheduleDigest();
  armFetchSchedule(app.startFetchRun);
  // A fresh install with the container already on builds its image now, not on the first fetch.
  if (config.browserContainer !== 'off') startBrowserContainerRefresh();
  app.finishStarting();
  // The e2e harness waits for this line before it talks to the API.
  log(`[api] listening on ${address}`);
}

const server = app.createServer().listen(config.api.port, config.api.host, () => {
  log(`[api] starting on ${address}: the dashboard shows a spinner until the store is ready`);
  startServices().catch((err: unknown) => {
    log(`[api] could not start: ${err instanceof Error ? err.message : String(err)}`, 'error');
    process.exit(1);
  });
});

// Without this the raw EADDRINUSE stack scrolls past and it looks like "the API didn't start".
server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') {
    log(
      `[api] Port ${config.api.port} is already in use — free it or set DASHBOARD_PORT to another port.`,
      'error',
    );
  } else {
    log(`[api] ${err.message}`, 'error');
  }
  process.exit(1);
});

// Ends the run's tree at once and records the run as stopped. Left alone, a run outlives this
// process on POSIX; on Windows Node's job object ends the fetcher, but not the Python under uv.
const shutdown = async () => {
  // The upkeep child runs in its own process group, so no signal sent to this one reaches it.
  starting.abort();
  server.close();
  clearInterval(services?.housekeeping);
  stopFetchSchedule();
  stopFetchRun();
  stopSiteBrowsers();
  stopDigest();
  // After the run's stop: its sidecar reads EOF and closes the browsers within podman stop's grace.
  await Promise.all([services?.worker.stop(), stopBrowserContainerOnExit()]);
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// A closed terminal. Left to the default, the API died alone while its upkeep child went on
// rewriting the store under the next start (review, 2026-11-09).
process.on('SIGHUP', shutdown);
