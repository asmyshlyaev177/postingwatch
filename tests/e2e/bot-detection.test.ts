/**
 * BotD and FingerprintJS in the fetcher's two browsers: the real sidecar launch on scratch
 * profiles, each page opened through the fetcher's own functions. No fetch runs: nothing above
 * the browser changes what a page can detect, and the Google sweep would spend 80 s pacing queries.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  listenOnFreePort,
  quietEnv,
  removeProfileOnceClosed,
  removeStoppedDir,
} from './harness.js';

const resolvePackageFile = createRequire(import.meta.url).resolve;

const LIBRARIES = new Map([
  ['/lib/botd.js', resolvePackageFile('@fingerprintjs/botd/dist/botd.esm.js')],
  ['/lib/fingerprint.js', resolvePackageFile('@fingerprintjs/fingerprintjs/dist/fp.esm.js')],
]);

// Both libraries call FingerprintJS's CDN on one load in a thousand unless monitoring is off.
const PROBE_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Frontend Engineer</title></head>
<body><h1>Frontend Engineer</h1><p>A remote team is hiring.</p>
<script type="module">
  import { load as loadBotd } from '/lib/botd.js';
  import { load as loadFingerprint } from '/lib/fingerprint.js';
  let report;
  try {
    const botd = await loadBotd({ monitoring: false });
    const verdict = botd.detect();
    const fired = Object.entries(botd.getDetections()).filter(([, d]) => d.bot).map(([name]) => name);
    const { components } = await (await loadFingerprint({ monitoring: false })).get();
    const gl = document.createElement('canvas').getContext('webgl');
    report = {
      botd: { ...verdict, fired },
      audio: components.audio.value,
      canvas: components.canvas.value?.geometry,
      webgl: gl ? gl.getParameter(gl.VERSION) : null,
    };
  } catch (err) {
    report = { error: String(err) };
  }
  await fetch(location.pathname + '/report', { method: 'POST', body: JSON.stringify(report) });
</script></body></html>`;

interface Report {
  error?: string;
  /** BotD's verdict, and the detectors that reached it. */
  botd?: { bot: boolean; botKind?: string; fired: string[] };
  audio?: number;
  /** The geometry canvas as a PNG data URL. */
  canvas?: string;
  /** The WebGL version a context reports; null when none could be created. */
  webgl?: string | null;
}

interface Probe {
  url: (pathname: string) => string;
  /** What each page reported, under its path. */
  reports: Map<string, Report>;
  close: () => Promise<void>;
}

/** Serves the probe page at every path, and the two libraries it loads. */
async function startProbe(): Promise<Probe> {
  const reports = new Map<string, Report>();
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://probe');
    const library = LIBRARIES.get(pathname);
    if (library) {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      fs.createReadStream(library).pipe(res);
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        reports.set(pathname.replace(/\/report$/, ''), JSON.parse(body) as Report);
        res.writeHead(204).end();
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(PROBE_PAGE);
  });
  const base = await listenOnFreePort(server);
  return {
    url: (pathname) => `${base}${pathname}`,
    reports,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// extractPageContent's default. The probe reported within 0.6 s of load (2026-09-29).
const WAIT_MS = 1300;

let dataDir = '';
let probe: Probe;
let browser: typeof import('@postingwatch/fetcher/browser');
let sidecar: typeof import('@postingwatch/fetcher/sidecar');

/** Every way the fetcher opens a page, each at a path of its own so its report names it. */
const PAGES = [
  {
    name: 'a list page in the main browser',
    path: '/main/list',
    open: (url: string) => browser.extractPageContent(url),
  },
  {
    name: 'a posting in the main browser',
    path: '/main/posting',
    open: (url: string) =>
      browser.forEachPageParallel(
        [url],
        { workers: 1, waitMs: WAIT_MS, profile: {} },
        async () => {},
      ),
  },
  {
    name: 'a search page in the search browser',
    path: '/search/results',
    open: (url: string) =>
      browser.extractPageContent(url, 'body', WAIT_MS, {
        name: 'search',
        useSearchBrowser: true,
      }),
  },
];

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-e2e-bot-detection-'));
  // Before the import: config is read once, when its module loads.
  Object.assign(process.env, quietEnv(dataDir), {
    CHROME_USER_DATA_DIR: path.join(dataDir, 'main-profile'),
  });
  [browser, sidecar, probe] = await Promise.all([
    import('@postingwatch/fetcher/browser'),
    import('@postingwatch/fetcher/sidecar'),
    startProbe(),
  ]);
  for (const page of PAGES) await page.open(probe.url(page.path));
});

afterAll(async () => {
  await sidecar?.shutdownSidecar();
  await probe?.close();
  // quietEnv puts the search profile there.
  for (const dir of ['main-profile', 'search-profile']) {
    await removeProfileOnceClosed(path.join(dataDir, dir));
  }
  removeStoppedDir(dataDir);
});

describe('BotD', () => {
  it.each(PAGES)('sees a person on $name', ({ path: pagePath }) => {
    const report = probe.reports.get(pagePath);
    expect(report, 'the page never reported, so its probe never ran').toBeDefined();
    expect(report?.error).toBeUndefined();
    expect(report?.botd).toEqual({ bot: false, fired: [] });
  });
});

// whoishiring.io's map throws without WebGL and renders nothing (2026-10-03). Omarchy's
// brave-flags.conf passes --use-gl=desktop, which leaves a Wayland browser no GL context.
// POSTINGWATCH_E2E_NO_GPU=1 skips it on a machine with no GPU at all, as a Windows guest in QEMU is:
// Chromium no longer falls back to software WebGL by itself (tests/install/windows.test.ts).
describe.skipIf(process.env.POSTINGWATCH_E2E_NO_GPU === '1')('WebGL', () => {
  it.each(PAGES)('creates a context on $name', ({ path: pagePath }) => {
    expect(probe.reports.get(pagePath)?.webgl).toMatch(/^WebGL/);
  });
});

const digest = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 12);

/**
 * What Brave farbles with a key per browser session, which Chromium renders the same in every
 * browser. Each must be a real read: one that failed in one browser would differ for no reason.
 */
function getFarbledTraits(report: Report | undefined): { audio: number; canvas: string } {
  const { audio = -1, canvas = '' } = report ?? {};
  expect(audio, 'the audio signal was read').toBeGreaterThan(0);
  expect(canvas, 'the geometry canvas was read').toMatch(/^data:image\/png;base64,/);
  return { audio, canvas: digest(canvas) };
}

describe('FingerprintJS', () => {
  // Not the visitor id: a fresh browser's first text canvas differs from every later one, so the
  // id changed between a browser's first page and its second (2026-09-29).
  it('reads the main and the search browser as two devices', () => {
    const main = getFarbledTraits(probe.reports.get('/main/posting'));
    const search = getFarbledTraits(probe.reports.get('/search/results'));
    expect(search).not.toEqual(main);
  });
});
