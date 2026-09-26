/**
 * What every e2e suite shares: a browser on a scratch profile for the file, a
 * scratch API per test, `pnpm fetcher` against the fixture server, and reads of
 * what the run recorded.
 */

import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Job, JobsPage, SiteReport } from '@jobbot/api/contract';

const execFileAsync = promisify(execFile);

export const ROOT = path.resolve(import.meta.dirname, '../..');

/**
 * Every LLM gate and notifier off. The live .env and settings.jsonc hold real
 * Telegram and OpenRouter credentials, and a key not named here would come from
 * them, so neither file is read at all.
 */
export function quietEnv(dataDir: string): Record<string, string> {
  return {
    ENV_FILE: path.join(dataDir, 'none.env'),
    SETTINGS_FILE: path.join(dataDir, 'none.jsonc'),
    DATA_DIR: dataDir,
    KEYWORDS: '',
    MAX_AGE_DAYS: '3',
    RELEVANCE_PROMPT: '',
    IS_REMOTE_PROMPT: '',
    ELIGIBILITY_PROMPT: '',
    JOB_PROMPT: '',
    MERGED_PROMPT: '',
    OPENROUTER_API_KEY: '',
    MIN_MONTHLY_SALARY_USD: '0',
    CHECK_LANGUAGE_REQUIREMENTS: 'false',
    EXCLUDED_LOCATIONS: '',
    NOTIFY_TO: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_CHAT_ID: '',
    SMTP_HOST: '',
    NOTIFY_DEBOUNCE_MS: '500',
    SKIP_DESKTOP_NOTIFICATIONS: 'true',
    // The live setting, so a challenge takes the path a real run takes; no one
    // is at the keyboard to solve it, and the fixture walls lift by themselves.
    BOT_BYPASS_MODE: 'auto',
    BOT_FOCUS_TAB: 'false',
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

/**
 * Removed while the browser was still closing, a profile came back
 * half-written, so this waits for the endpoint it records to stop answering.
 */
export async function removeProfileOnceClosed(profileDir: string): Promise<void> {
  const record = path.join(profileDir, '.jobbot-cdp');
  const endpoint = fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim() : '';
  if (endpoint) {
    await waitFor(
      () =>
        fetch(`http://${endpoint}/json/version`).then(
          () => false,
          () => true,
        ),
      (gone) => gone,
      20_000,
    ).catch(() => {});
  }
  fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

/**
 * The main browser for a file's runs, on a profile of its own. A run on the live
 * profile launched and closed the browser a real fetch was attached to, which
 * killed that fetch mid-run (2026-09-23). Each run attaches through the profile's
 * endpoint record; the holder's sidecar takes the browser down on stop().
 */
export async function startSuiteBrowser(): Promise<SuiteBrowser> {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-e2e-profile-'));
  const holder = holdProfile(profileDir);
  await holder.ready;
  return { profileDir, stop: () => releaseProfile(holder, profileDir) };
}

/**
 * Holds a browser on `profileDir` from its own process until stopped, the way a
 * run that was killed leaves one behind.
 */
export function holdProfile(profileDir: string): { ready: Promise<void>; stop: () => void } {
  const child = spawn('pnpm', ['exec', 'tsx', path.join(import.meta.dirname, 'hold-profile.ts')], {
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
  stop(): void;
}

/** A fresh API on a fresh DATA_DIR, so no record or link claim crosses tests. */
export async function startApi(
  browser: SuiteBrowser,
  extraEnv: Record<string, string> = {},
): Promise<Api> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-e2e-'));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = {
    ...quietEnv(dataDir),
    CHROME_USER_DATA_DIR: browser.profileDir,
    ...extraEnv,
  };
  const child: ChildProcess = spawn('pnpm', ['exec', 'tsx', 'packages/api/src/index.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
      DASHBOARD_PORT: String(port),
      API_HOST: '127.0.0.1',
    },
    stdio: 'ignore',
  });
  const json = async <T>(p: string): Promise<T> => (await fetch(`${url}${p}`)).json() as Promise<T>;
  await waitFor(
    () => fetch(`${url}/api/health`),
    (r) => r.ok,
    30_000,
  );
  return {
    url,
    dataDir,
    env,
    json,
    stop: () => {
      child.kill();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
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
  const sitesFile = path.join(api.dataDir, 'sites.json');
  fs.writeFileSync(sitesFile, JSON.stringify(sites, null, 2));

  let output: string;
  let exitCode = 0;
  try {
    const { stdout, stderr } = await execFileAsync('pnpm', ['fetcher'], {
      cwd: ROOT,
      env: {
        ...process.env,
        ...api.env,
        ...extraEnv,
        SITES_FILE: sitesFile,
        JOBBOT_API_URL: api.url,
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
  const record = fs.readFileSync(path.join(profileDir, '.jobbot-cdp'), 'utf8');
  const targets = (await (await fetch(`http://${record.trim()}/json/list`)).json()) as Array<{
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
  const port = await freePort();
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${port}`,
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

/** The health row for one site name, which is the hostname of its URL. */
export function healthOf(outcome: FetchOutcome, site: string): SiteReport {
  const row = outcome.health.find((r) => r.site === site);
  if (!row) throw new Error(`no site-health row for ${site}: ${JSON.stringify(outcome.health)}`);
  return row;
}
