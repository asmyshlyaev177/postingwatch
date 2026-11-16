/**
 * E2E fixture server: Express + Vite SSR, so every page response ships
 * pre-rendered HTML and no first paint reads "Loading…". Hydration then takes
 * over for interactive navigation, and /api/* returns the JSON job fixtures.
 *
 * In tests, `await createTestServer()` gives a `url` on a dynamic port.
 * Standalone (`pnpm e2e-server`) it takes DEFAULT_PORT 3456, for a look in a browser. It prints
 * no fetch command: `pnpm fetcher` takes the live .env, settings and API; `pnpm test:e2e` does not.
 */

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import express from 'express';
import type { Express } from 'express';
import { createServer as createViteServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { JOBS } from './fixture-app/src/fixtures.js';
import { registerArc } from './scenarios/arc.js';
import { registerApplyForms } from './scenarios/apply-forms.js';
import { registerAshby } from './scenarios/ashby.js';
import { registerCareersSite } from './scenarios/careers-site.js';
import { registerCopies } from './scenarios/copies.js';
import { registerDrift } from './scenarios/drift.js';
import { registerGoogle } from './scenarios/google.js';
import { registerIndeed } from './scenarios/indeed.js';
import { registerLinkedin } from './scenarios/linkedin.js';
import { registerPitfalls } from './scenarios/pitfalls.js';
import { registerBotWalls } from './scenarios/bot-walls.js';
import { registerOutage } from './scenarios/outage.js';
import { registerRemotefirstjobs } from './scenarios/remotefirstjobs.js';
import { registerZiprecruiter } from './scenarios/ziprecruiter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_APP_ROOT = path.resolve(__dirname, 'fixture-app');
const INDEX_HTML = path.join(FIXTURE_APP_ROOT, 'index.html');

export const DEFAULT_PORT = 3456;

// ── API data ─────────────────────────────────────────────────────────────────

const randomDelay = () => new Promise((r) => setTimeout(r, 400 + Math.floor(Math.random() * 1800)));

function registerApiRoutes(app: Express): void {
  app.get('/api/jobs', async (_req, res) => {
    await randomDelay();
    res.json(JOBS);
  });

  app.get('/api/jobs/:id', async (req, res) => {
    await randomDelay();
    const job = JOBS.find((j) => j.id === req.params.id);
    if (!job) return res.status(404).json({ error: 'Not found' });
    res.json(job);
  });
}

// ── Scenario: postings that start loading and never finish ───────────────────

/**
 * Two ways a posting leaves a tab loading and never done, under /generic/ so
 * the site resolves to the generic handler:
 *
 * - `silent` never writes a byte. The navigation never commits, so the tab
 *   sits on about:blank with the throbber running.
 * - `wedged` commits, then blocks its renderer inside the document it is still
 *   streaming. The tab shows a half-drawn page that answers nothing.
 *
 * They wedge different awaits — the first a `Page.navigate`, the second every
 * `Runtime.evaluate` after it — so the run must survive both.
 */
const HANGING_DETAIL_PATHS = {
  silent: '/generic/jobs/90001',
  wedged: '/generic/jobs/90002',
} as const;

function registerHangingScenario(app: Express): void {
  app.get('/scenarios/hanging', (req, res) => {
    const base = `${req.protocol}://${req.get('host')}`;
    const links = Object.values(HANGING_DETAIL_PATHS)
      .map((p) => `<li><a href="${base}${p}">Frontend Engineer — Black Hole Inc</a></li>`)
      .join('');
    res
      .type('html')
      .end(
        `<!doctype html><html><head><title>Open Positions</title></head>` +
          `<body><h1>Open Positions</h1><ul>${links}</ul></body></html>`,
      );
  });

  // No response, ever. closeAllConnections() in close() is what lets the
  // server still shut down with these sockets held open.
  app.get(HANGING_DETAIL_PATHS.silent, () => {});

  app.get(HANGING_DETAIL_PATHS.wedged, (_req, res) => {
    res.type('html').write(
      `<!doctype html><html><head><title>Frontend Engineer</title></head>` +
        `<body><h1>Frontend Engineer</h1><p>About the role` +
        // Chunked, headers sent, body unterminated: the load event never fires
        // and the main thread never yields again.
        `<script>while (true) {}</script>`,
    );
  });
}

// ── SSR handler ──────────────────────────────────────────────────────────────

async function registerSsrHandler(app: Express, vite: ViteDevServer): Promise<void> {
  app.use(async (req, res, next) => {
    const url = req.originalUrl;

    try {
      // Read and transform the HTML template (injects HMR scripts in dev)
      let template = fs.readFileSync(INDEX_HTML, 'utf-8');
      template = await vite.transformIndexHtml(url, template);

      // Load the server entry and render
      const { render } = (await vite.ssrLoadModule('/src/entry-server.tsx')) as {
        render: (url: string, baseUrl: string) => { html: string; initialDataScript: string };
      };

      const baseUrl = `${req.protocol}://${req.get('host')}`;
      const { html, initialDataScript } = render(url, baseUrl);

      const finalHtml = template
        .replace('<!--ssr-outlet-->', html)
        .replace('</head>', `${initialDataScript}</head>`);

      res.status(200).set({ 'Content-Type': 'text/html' }).end(finalHtml);
    } catch (err) {
      vite.ssrFixStacktrace(err as Error);
      next(err);
    }
  });
}

// ── Factory ───────────────────────────────────────────────────────────────────

/** Vite's dependency cache, one per server: files running alongside would rewrite a shared one. */
export const privateViteCache = (): string =>
  fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-e2e-vite-'));

export interface TestServer {
  url: string;
  close(): Promise<void>;
}

export async function createTestServer(port = 0): Promise<TestServer> {
  const app = express();

  // Create Vite dev server in middleware mode (no HTTP server — we embed it in Express)
  const cacheDir = privateViteCache();
  const vite = await createViteServer({
    root: FIXTURE_APP_ROOT,
    cacheDir,
    // No hot reload, so no websocket server: it listens on every interface at one fixed port, which
    // the files running side by side clash on, and Windows Firewall asks the user about it.
    server: { middlewareMode: true, ws: false },
    appType: 'custom', // we handle HTML serving ourselves (SSR)
    logLevel: 'warn',
  });

  // Order matters: API routes must be registered before Vite/SSR handler
  registerApiRoutes(app);
  registerHangingScenario(app);
  // Board-shaped scenarios in ./scenarios/, some answering only their own host.
  registerArc(app);
  registerAshby(app);
  registerCareersSite(app);
  registerApplyForms(app);
  registerDrift(app);
  registerIndeed(app);
  registerLinkedin(app);
  registerGoogle(app);
  registerPitfalls(app);
  registerCopies(app);
  registerBotWalls(app);
  registerOutage(app);
  registerZiprecruiter(app);
  registerRemotefirstjobs(app);
  app.use(vite.middlewares); // static assets (JS, CSS, HMR)
  await registerSsrHandler(app, vite);

  return new Promise<TestServer>((resolve, reject) => {
    const httpServer = http.createServer(app);
    httpServer.on('error', reject);
    httpServer.listen(port, '127.0.0.1', () => {
      const { port: assignedPort } = httpServer.address() as { port: number };
      const url = `http://localhost:${assignedPort}`;
      resolve({
        url,
        close: async () => {
          // Close Vite first (drops HMR websockets), then the HTTP server.
          // Use a timeout so a hung Vite close doesn't block the test runner.
          await Promise.race([vite.close(), new Promise((r) => setTimeout(r, 5_000))]);
          // The hanging scenario holds a request open, and close() waits for
          // open connections — so drop them first.
          httpServer.closeAllConnections();
          await new Promise<void>((res) => httpServer.close(() => res()));
          fs.rmSync(cacheDir, { recursive: true, force: true });
        },
      });
    });
  });
}

// ── Standalone entry ─────────────────────────────────────────────────────────

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const server = await createTestServer(port);
  console.log(`\nE2E fixture server running at ${server.url}`);
  console.log(`  List page    ${server.url}/generic/jobs`);
  console.log(`  Job detail   ${server.url}/generic/jobs/10001`);
  console.log(`  Auth wall    ${server.url}/scenarios/auth-wall`);
  console.log(`  Bot check    ${server.url}/scenarios/bot-challenge`);
  console.log(`  Bot blocks   ${server.url}/bot-walls/blocks/jobs`);
  console.log(`  /verify wall ${server.url}/bot-walls/verify/jobs`);
  console.log(`  Error page   ${server.url}/scenarios/error`);
  console.log(`  Never loads  ${server.url}/scenarios/hanging`);
  console.log(
    `  Pitfalls     ${server.url}/pitfalls/challenge/jobs (and redirect, boards, capped, late-list)`,
  );
  console.log('\nTo run the scraper against it on scratch settings: pnpm test:e2e\n');
  console.log('Press Ctrl+C to stop.');

  process.on('SIGINT', async () => {
    await server.close();
    process.exit(0);
  });
}
