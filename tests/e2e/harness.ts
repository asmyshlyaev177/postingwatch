/**
 * What every e2e suite shares: a browser on a scratch profile for the file, a
 * scratch API per test, `pnpm fetcher` against the fixture server, and reads of
 * what the run recorded.
 */

import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { exec, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import CDP from 'chrome-remote-interface';
import type { Job, JobsPage, SiteReport } from '@postingwatch/api/contract';
import { spawnNodeChild } from '@postingwatch/core/child-process';
import type { NodeChild } from '@postingwatch/core/child-process';
import { createTestServer, privateViteCache } from './server.js';
import type { TestServer } from './server.js';

// Through the shell, as a user types it: on Windows pnpm is a .cmd shim, which execFile cannot start.
const execAsync = promisify(exec);

export const ROOT = path.resolve(import.meta.dirname, '../..');

/**
 * Every LLM gate and notifier off. The live settings.jsonc holds real Telegram and
 * OpenRouter credentials, so it is not read: SETTINGS_FILE points into the scratch
 * data dir, where the API seeds the settings file from this environment.
 */
export function quietEnv(dataDir: string): Record<string, string> {
  return {
    SETTINGS_FILE: path.join(dataDir, 'none.jsonc'),
    // A live BROWSER_CONTAINER setting moved the suite's profiles under data/container-profiles (2026-10-23).
    BROWSER_CONTAINER: 'off',
    // The sweep's human pauses (1.3 s per page, 2.5 s per query, 33 queries) set the suite's length at 346 s for the paging file alone (2026-10-23).
    SEARCH_PACE_SCALE: '0.05',
    DATA_DIR: dataDir,
    KEYWORDS: '',
    MAX_AGE_DAYS: '3',
    MERGED_PROMPT: '',
    OPENROUTER_API_KEY: '',
    // A test that reads a careers page through the job names call turns it on itself.
    EXTRACT_MODEL: '',
    MIN_MONTHLY_SALARY_USD: '0',
    CHECK_LANGUAGE_REQUIREMENTS: 'false',
    EXCLUDED_LOCATIONS: '',
    NOTIFY_TO: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    SMTP_HOST: '',
    NOTIFY_DEBOUNCE_MS: '500',
    SKIP_DESKTOP_NOTIFICATIONS: 'true',
    // Unset, the list is the built-in default: real boards. Each fetch names its own.
    JOB_SITES: '',
    // The live setting, so a challenge takes the path a real run takes; no one
    // is at the keyboard to solve it, and the fixture walls lift by themselves.
    BOT_BYPASS_MODE: 'auto',
    BOT_FOCUS_TAB: 'false',
    // Every browser the suite opens takes this class, which a compositor rule can keep off the
    // monitor in use; without one, each window opens wherever the focus is.
    WINDOW_CLASS: 'postingwatch-e2e',
    BOT_MANUAL_TIMEOUT_MS: '12000',
    SEARCH_USER_DATA_DIR: path.join(dataDir, 'search-profile'),
    SEARCH_PROFILE_COUNT: '1',
    // A run attaches to whatever answers on these before it looks at a profile;
    // the defaults, 9223 and 9224, may be a browser of the user's.
    CHROME_CDP_URL: 'http://127.0.0.1:1',
    SEARCH_CDP_URL: 'http://127.0.0.1:1',
    HUMAN_INPUT: 'false',
  };
}

/** A port free now, for a process to take later: another file running alongside may take it first. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** Listening on a port the OS picks at bind time, which no file running alongside can take. */
export async function listenOnFreePort(server: http.Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as net.AddressInfo;
  return `http://127.0.0.1:${port}`;
}

export async function waitFor<T>(
  read: () => Promise<T>,
  ok: (v: T) => boolean,
  ms = 60_000,
): Promise<T> {
  const deadline = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (ok(last)) return last;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out; last value: ${JSON.stringify(last)}`);
}

export interface SuiteBrowser {
  profileDir: string;
  stop(): Promise<void>;
}

/** Stops a holder, then removes its profile once the browser has gone. */
export async function releaseProfile(
  holder: { stop: () => void },
  profileDir: string,
): Promise<void> {
  holder.stop();
  await removeProfileOnceClosed(profileDir);
}

/** The address of the browser a profile records, `host:port` before the browser's own id. */
function readEndpoint(profileDir: string): { host: string; port: number } | undefined {
  const record = path.join(profileDir, '.postingwatch-cdp');
  if (!fs.existsSync(record)) return undefined;
  const [address = ''] = fs.readFileSync(record, 'utf8').split(' ');
  const { hostname, port } = new URL(`http://${address}`);
  return { host: hostname, port: Number(port) };
}

function readRecordedEndpoint(profileDir: string): { host: string; port: number } {
  const endpoint = readEndpoint(profileDir);
  if (!endpoint) throw new Error(`no browser is recorded in ${profileDir}`);
  return endpoint;
}

/**
 * Removed while the browser was still closing, a profile came back
 * half-written, so this waits for the endpoint it records to stop answering.
 */
export async function removeProfileOnceClosed(profileDir: string): Promise<void> {
  const endpoint = readEndpoint(profileDir);
  if (endpoint) {
    await waitFor(
      () =>
        fetch(`http://${endpoint.host}:${endpoint.port}/json/version`).then(
          () => false,
          () => true,
        ),
      (gone) => gone,
      20_000,
    ).catch(() => {});
  }
  removeStoppedDir(profileDir);
}

/** Removes a folder a process just let go of. Windows keeps a dead process's files locked a moment
 *  longer, and an at-once removal failed with EPERM (Windows VM, 2026-10-11). */
export const removeStoppedDir = (dir: string): void =>
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });

/**
 * The main browser for a file's runs, on a profile of its own. A run on the live
 * profile launched and closed the browser a real fetch was attached to, which
 * killed that fetch mid-run (2026-09-23). Each run attaches through the profile's
 * endpoint record; the holder's sidecar takes the browser down on stop().
 */
export async function startSuiteBrowser(): Promise<SuiteBrowser> {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-e2e-profile-'));
  const holder = holdProfile(profileDir);
  await holder.ready;
  return { profileDir, stop: () => releaseProfile(holder, profileDir) };
}

/**
 * Holds a browser on `profileDir` from its own process until stopped, the way a
 * run that was killed leaves one behind.
 */
export function holdProfile(profileDir: string): { ready: Promise<void>; stop: () => void } {
  // Node itself, not `pnpm exec`: on Windows pnpm is a .cmd shim, which spawn cannot start.
  const holder = path.join(import.meta.dirname, 'hold-profile.ts');
  const child = spawn(process.execPath, ['--import', 'tsx', holder], {
    cwd: ROOT,
    env: { ...process.env, ...quietEnv(profileDir), CHROME_USER_DATA_DIR: profileDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (buf: Buffer) => (stderr += buf.toString()));
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('browser never came up')), 120_000);
    child.stdout.on('data', (buf: Buffer) => {
      if (!buf.toString().includes('HOLDING')) return;
      clearTimeout(timer);
      resolve();
    });
    child.on('exit', (code) => reject(new Error(`holder exited early (${code}):\n${stderr}`)));
  });
  return { ready, stop: () => void child.kill() };
}

export interface Api {
  url: string;
  dataDir: string;
  env: Record<string, string>;
  json<T>(p: string): Promise<T>;
  /** Ends the API's tree, then removes its DATA_DIR once the process is gone. */
  stop(): Promise<void>;
}

const MAX_PORT_TRIES = 3;

/** What index.ts prints once it listens; a process that loses its port exits instead. */
const isApiListeningLine = (line: string): boolean => line.includes('[api] listening on');

/**
 * An API process on `env`, once it says itself that it listens. Asking /api/health could reach
 * another file's API on a port taken in between; a process that loses its port exits, and the
 * next free one is tried.
 */
export async function spawnApi(
  env: Record<string, string>,
): Promise<{ url: string; child: NodeChild }> {
  for (let tries = 1; ; tries++) {
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    let sayListening: (isUp: boolean) => void = () => {};
    const listening = new Promise<boolean>((resolve) => (sayListening = resolve));
    const child = spawnNodeChild({
      command: 'api',
      cwd: ROOT,
      env: { ...process.env, ...env, DASHBOARD_PORT: String(port), API_HOST: '127.0.0.1' },
      onLine: (line, stream) => {
        if (stream === 'stdout' && isApiListeningLine(line)) sayListening(true);
      },
      onEnd: () => sayListening(false),
    });
    if (await isListening(listening, child)) return { url, child };
    if (tries === MAX_PORT_TRIES) throw new Error(`no API listened on ${tries} free ports`);
  }
}

/** True once the process prints that it listens, false if it exits first. */
async function isListening(listening: Promise<boolean>, child: NodeChild): Promise<boolean> {
  const timer = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('the API never listened')), 60_000),
  );
  try {
    return await Promise.race([listening, timer]);
  } catch (err) {
    await child.kill().catch(() => {});
    throw err;
  }
}

/**
 * A fresh API on a fresh DATA_DIR, so no record or link claim crosses tests. Without a browser
 * the API has no profile to name, for a file that submits postings over HTTP only.
 */
export async function startApi(
  browser: SuiteBrowser | null,
  extraEnv: Record<string, string> = {},
): Promise<Api> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-e2e-'));
  const env = {
    ...quietEnv(dataDir),
    ...(browser ? { CHROME_USER_DATA_DIR: browser.profileDir } : {}),
    ...extraEnv,
  };
  const { url, child } = await spawnApi(env);
  const json = async <T>(p: string): Promise<T> => (await fetch(`${url}${p}`)).json() as Promise<T>;
  return {
    url,
    dataDir,
    env,
    json,
    stop: async () => {
      // Already gone is what a stop asks for.
      await child.kill().catch(() => {});
      removeStoppedDir(dataDir);
    },
  };
}

/** What a file's tests share, and the API of the test running now. */
export interface Suite {
  server: TestServer;
  browser: SuiteBrowser;
  api: Api;
}

/**
 * A file's fixture server and browser, and a fresh API per test on a scratch DATA_DIR, so
 * neither the record nor a link claim carries across tests. `resetScenarios` runs before each,
 * and `apiEnv` goes over each API's quiet environment.
 */
export function useSuite(
  resetScenarios: () => void = () => {},
  apiEnv: Record<string, string> = {},
): Suite {
  const suite = {} as Suite;
  beforeAll(async () => {
    [suite.server, suite.browser] = await Promise.all([createTestServer(), startSuiteBrowser()]);
  }, 120_000);
  afterAll(async () => {
    await suite.browser?.stop();
    await suite.server?.close();
  });
  beforeEach(async () => {
    resetScenarios();
    suite.api = await startApi(suite.browser, apiEnv);
  }, 60_000);
  afterEach(() => suite.api?.stop());
  return suite;
}

interface LogLine {
  event?: string;
  msg?: string;
  site?: string;
}

/** The fetcher's NDJSON log lines from every run on this DATA_DIR. */
export function fetchLog(dataDir: string): LogLine[] {
  return fs
    .readdirSync(dataDir)
    .filter((f) => f.startsWith('fetch-') && f.endsWith('.log'))
    .flatMap((f) => fs.readFileSync(path.join(dataDir, f), 'utf8').split('\n'))
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as LogLine];
      } catch {
        return [];
      }
    });
}

export interface FetchOutcome {
  output: string;
  exitCode: number;
  /** Every job the API holds once nothing is left to classify. */
  jobs: Job[];
  events: string[];
  messages: string[];
  /** The site-health report over all time, as the dashboard would read it. */
  health: SiteReport[];
}

const settled = (page: JobsPage): boolean =>
  page.items.every((j) => j.status !== 'pending' && j.status !== 'processing');

/** One `pnpm fetcher` run over `sites`, read back once the classifier is idle. */
export async function runFetch(
  api: Api,
  sites: string[],
  extraEnv: Record<string, string> = {},
): Promise<FetchOutcome> {
  let output: string;
  let exitCode = 0;
  try {
    const { stdout, stderr } = await execAsync('pnpm fetcher', {
      cwd: ROOT,
      env: {
        ...process.env,
        ...api.env,
        ...extraEnv,
        JOB_SITES: sites.join('\n'),
        POSTINGWATCH_API_URL: api.url,
      },
      timeout: 280_000,
    });
    output = stdout + stderr;
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    output = (e.stdout ?? '') + (e.stderr ?? '');
    exitCode = e.code ?? 1;
  }

  const page = await waitFor(() => api.json<JobsPage>('/api/jobs?limit=200&days=0'), settled);
  const lines = fetchLog(api.dataDir);
  return {
    output,
    exitCode,
    jobs: page.items,
    events: lines.map((l) => l.event ?? ''),
    messages: lines.map((l) => l.msg ?? ''),
    health: await api.json<SiteReport[]>('/api/site-health?days=0'),
  };
}

/** Page tabs open in a profile's browser, found through the endpoint the profile records. */
export async function openTabs(profileDir: string): Promise<string[]> {
  const { host, port } = readRecordedEndpoint(profileDir);
  const targets = (await (await fetch(`http://${host}:${port}/json/list`)).json()) as Array<{
    type: string;
    url: string;
  }>;
  return targets.filter((t) => t.type === 'page').map((t) => t.url);
}

export interface TelegramCall {
  method: string;
  text: string;
  at: number;
}

export interface FakeTelegram {
  url: string;
  calls: TelegramCall[];
  close: () => Promise<void>;
}

/** Answers every Bot API call ok and records what it was asked to send. */
export async function startFakeTelegram(): Promise<FakeTelegram> {
  const calls: TelegramCall[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const method = (req.url ?? '').split('/').pop() ?? '';
      const parsed = body ? (JSON.parse(body) as { text?: string }) : {};
      calls.push({ method, text: parsed.text ?? '', at: Date.now() });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { username: 'fake_bot' } }));
    });
  });
  return {
    url: await listenOnFreePort(server),
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Telegram on, pointed at the stand-in, so a digest goes out and reaches nobody. */
export const telegramEnv = (telegram: FakeTelegram): Record<string, string> => ({
  TELEGRAM_BOT_TOKEN: '1234:fake',
  TELEGRAM_CHAT_ID: '99',
  TELEGRAM_STREAM_ENTRIES: 'false',
  TELEGRAM_API_BASE: telegram.url,
});

export interface FakeModel {
  url: string;
  /** The listing title each chat call asked about, in order, or null when the call names none. */
  calls: Array<string | null>;
  /** Each chat call's prompt, in the order of `calls`. */
  prompts: string[];
  /** Each chat call's model, in the order of `calls`. */
  models: string[];
  /** Hold the next `n` chat calls open, as a stalled provider does, then answer again. */
  stallNext(n: number): void;
  /** Hold every chat call open until set back: the model is down. */
  setDown(down: boolean): void;
  /** Answer every chat call 400, as OpenRouter answers a model name it does not know. */
  setUnknown(unknown: boolean): void;
  close(): Promise<void>;
}

function readChatRequest(body: string): { prompt: string; model: string } {
  const { messages = [], model = '' } = JSON.parse(body) as {
    messages?: Array<{ role: string; content: string }>;
    model?: string;
  };
  return { prompt: messages.find((m) => m.role === 'user')?.content ?? '', model };
}

/** The posting a chat call asks about, by the `Title:` line the classifier's listing header opens with; it sends no URL. */
const getPostingOf = (prompt: string): string | null => /^Title: (.+)$/m.exec(prompt)?.[1] ?? null;

/**
 * OpenRouter as the classifier calls it: chat, answered with the facts `answerFor` gives
 * the posting or never answered, so the classifier's own timeout gives up.
 */
export async function startFakeModel(
  answerFor: (posting: string | null, model: string) => Record<string, unknown> = () => ({
    isJob: true,
  }),
): Promise<FakeModel> {
  const calls: Array<string | null> = [];
  const prompts: string[] = [];
  const models: string[] = [];
  let stalls = 0;
  let down = false;
  let unknown = false;
  const answerChat = (res: http.ServerResponse, posting: string | null, model: string): void => {
    if (down) return;
    if (unknown) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"stand-in/model is not a valid model ID","code":400}}');
      return;
    }
    if (stalls > 0) {
      stalls -= 1;
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    const content = JSON.stringify(answerFor(posting, model));
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      const { prompt, model } = readChatRequest(body);
      const posting = getPostingOf(prompt);
      calls.push(posting);
      prompts.push(prompt);
      models.push(model);
      answerChat(res, posting, model);
    });
  });
  return {
    url: await listenOnFreePort(server),
    calls,
    prompts,
    models,
    stallNext: (n) => {
      stalls = n;
    },
    setDown: (value) => {
      down = value;
    },
    setUnknown: (value) => {
      unknown = value;
    },
    close: () =>
      new Promise<void>((resolve) => {
        // The held calls would keep the server open.
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** The model pointed at the stand-in, with a timeout short enough to wait out in a test. */
export const modelEnv = (model: FakeModel): Record<string, string> => ({
  OPENROUTER_URL: model.url,
  OPENROUTER_API_KEY: 'sk-stand-in',
  OPENROUTER_PAID_MODEL: 'stand-in/model',
  // The stand-in answers chat completions only; a Decisions API request would read as a posting.
  PRESCREEN_MODEL: '',
  MERGED_PROMPT: 'Answer with the facts as one JSON object.',
  LLM_TIMEOUT_MS: '1500',
  // A job's three tries in seconds rather than a minute.
  LLM_RETRY_MS: '2000',
});

export interface Dashboard {
  url: string;
  close(): Promise<void>;
}

/** The dashboard from source, `/api` proxied to `apiUrl`, so `dist` stays what the live API serves. */
export async function startDashboard(apiUrl: string): Promise<Dashboard> {
  const { createServer } = await import('vite');
  const root = path.join(ROOT, 'packages', 'dashboard');
  const cacheDir = privateViteCache();
  // Its own config, so its plugins resolve from its package; the proxy set here wins over its default.
  const vite = await createServer({
    root,
    configFile: path.join(root, 'vite.config.ts'),
    cacheDir,
    logLevel: 'error',
    // Left to itself, Vite may listen on ::1 only; port 0 is the OS's pick at bind time.
    server: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: apiUrl, ws: true } } },
  });
  await vite.listen();
  const { port } = vite.httpServer?.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      await vite.close();
      fs.rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}

export interface Page {
  evaluate<T>(expression: string): Promise<T>;
  close(): Promise<void>;
}

/** A tab in a profile's browser, opened in the background so it takes no focus. */
export async function openPage(profileDir: string, url: string): Promise<Page> {
  const endpoint = readRecordedEndpoint(profileDir);
  const browser = await CDP(endpoint);
  const { targetId } = await browser.Target.createTarget({ url, background: true }).finally(() =>
    browser.close(),
  );
  const page = await waitFor(
    () => CDP({ ...endpoint, target: targetId }),
    () => true,
    10_000,
  );
  return {
    async evaluate<T>(expression: string): Promise<T> {
      const { result, exceptionDetails } = await page.Runtime.evaluate({
        expression,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.text}`);
      return result.value as T;
    },
    async close() {
      await page.close().catch(() => {});
      await CDP.Close({ ...endpoint, id: targetId }).catch(() => {});
    },
  };
}

/** The health row for one site name, which is the hostname of its URL. */
export function healthOf(outcome: FetchOutcome, site: string): SiteReport {
  const row = outcome.health.find((r) => r.site === site);
  if (!row) throw new Error(`no site-health row for ${site}: ${JSON.stringify(outcome.health)}`);
  return row;
}
