import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { RUNDLL32 } from '@jobbot/core/windows-programs';
import { ensureEnvFile, getUrlOpener, isStale } from '../scripts/start.js';

// config.ts reads .env when it loads, so start.ts must load it only after creating .env. A
// static import of config there would run this factory while the import above resolves.
const loaded = vi.hoisted(() => ({ config: false }));
vi.mock('@jobbot/core/config', () => {
  loaded.config = true;
  return {};
});

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SHORTCUT_FILES: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'JobBot.lnk',
  darwin: 'JobBot.command',
};
const dirs: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-start-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

/** Writes `file` under `dir`, dated `secondsAgo` in the past. */
function write(dir: string, file: string, secondsAgo: number): string {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, file);
  const when = new Date(Date.now() - secondsAgo * 1000);
  fs.utimesSync(full, when, when);
  return full;
}

/** A stand-in for a running API: it answers the health check and nothing else. */
async function startFakeApi(): Promise<number> {
  const server = http.createServer((req, res) => {
    res.statusCode = req.url === '/api/health' ? 200 : 404;
    res.end('{"ok":true}');
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/** `pnpm start` as a child process, with its output. */
function runStart(
  env: Record<string, string>,
  args: string[] = [],
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/start.ts', ...args], {
      cwd: REPO_ROOT,
      env: { ...process.env, PORTLESS: '', JOBBOT_API_URL: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
  });
}

describe('pnpm start', () => {
  it('loads no config on import, so a first run reads the .env it has just created', () => {
    expect(loaded.config).toBe(false);
  });

  it('creates .env on a first run, then stands down beside an API that already answers', async () => {
    const dir = makeTempDir();
    const port = await startFakeApi();
    const envFile = path.join(dir, '.env');

    const run = await runStart({
      ENV_FILE: envFile,
      SETTINGS_FILE: path.join(dir, 'settings.jsonc'),
      DATA_DIR: path.join(dir, 'data'),
      JOBBOT_SHORTCUT_DIR: makeTempDir(),
      API_HOST: '127.0.0.1',
      DASHBOARD_PORT: String(port),
    });

    expect(run.out).toContain(`created ${envFile}`);
    expect(run.out).toContain(`an API already answers at http://127.0.0.1:${port}`);
    expect(run.code).toBe(0);
    const example = fs.readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8');
    expect(fs.readFileSync(envFile, 'utf8')).toBe(example);
    expect(fs.existsSync(path.join(dir, 'data'))).toBe(false);
  }, 30_000);

  // Only Linux finds its opener on PATH, where a stand-in can take its place.
  it.runIf(process.platform === 'linux')(
    'opens the dashboard in the default browser when the shortcut asks, even with jobbot running',
    async () => {
      const dir = makeTempDir();
      const port = await startFakeApi();
      const opened = path.join(dir, 'opened');
      fs.writeFileSync(path.join(dir, 'xdg-open'), `#!/bin/sh\necho "$*" > '${opened}'\n`, {
        mode: 0o755,
      });

      await runStart(
        {
          ENV_FILE: path.join(dir, '.env'),
          SETTINGS_FILE: path.join(dir, 'settings.jsonc'),
          DATA_DIR: path.join(dir, 'data'),
          JOBBOT_SHORTCUT_DIR: makeTempDir(),
          API_HOST: '127.0.0.1',
          DASHBOARD_PORT: String(port),
          PATH: `${dir}:${process.env.PATH}`,
        },
        ['--open'],
      );

      await vi.waitFor(() =>
        expect(fs.readFileSync(opened, 'utf8')).toBe(`http://127.0.0.1:${port}\n`),
      );
    },
    30_000,
  );

  describe.runIf(SHORTCUT_FILES[process.platform])('on Windows and macOS', () => {
    /** A start against its own .env and desktop folder, beside a fake API, which it leaves be. */
    async function startWithDesktop(envFile: string): Promise<string> {
      const desktop = makeTempDir();
      await runStart({
        ENV_FILE: envFile,
        SETTINGS_FILE: path.join(path.dirname(envFile), 'settings.jsonc'),
        DATA_DIR: path.join(path.dirname(envFile), 'data'),
        JOBBOT_SHORTCUT_DIR: desktop,
        API_HOST: '127.0.0.1',
        DASHBOARD_PORT: String(await startFakeApi()),
      });
      return desktop;
    }

    it('adds the JobBot shortcut on the first run, which is the install', async () => {
      const desktop = await startWithDesktop(path.join(makeTempDir(), '.env'));

      expect(fs.readdirSync(desktop)).toEqual([SHORTCUT_FILES[process.platform]]);
    }, 60_000);

    // A shortcut the user deleted stays deleted; `pnpm shortcut` brings it back.
    it('adds none on a later start', async () => {
      const envFile = path.join(makeTempDir(), '.env');
      fs.writeFileSync(envFile, '');

      const desktop = await startWithDesktop(envFile);

      expect(fs.readdirSync(desktop)).toEqual([]);
    }, 60_000);
  });
});

describe('getUrlOpener', () => {
  const url = 'http://127.0.0.1:1356';

  it('hands the URL to the system with no shell between, where & or ^ would mean something', () => {
    expect(getUrlOpener(url, 'win32')).toEqual([RUNDLL32, ['url.dll,FileProtocolHandler', url]]);
    expect(getUrlOpener(url, 'darwin')).toEqual(['/usr/bin/open', [url]]);
  });
});

describe('ensureEnvFile', () => {
  it('copies .env.example into place on a fresh clone', () => {
    const dir = makeTempDir();
    const example = write(dir, '.env.example', 0);
    const target = path.join(dir, '.env');

    expect(ensureEnvFile(target, example)).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe(fs.readFileSync(example, 'utf8'));
  });

  it('never touches an existing .env, which holds the live secrets', () => {
    const dir = makeTempDir();
    const example = write(dir, '.env.example', 0);
    const target = path.join(dir, '.env');
    fs.writeFileSync(target, 'OPENROUTER_API_KEY=mine\n');

    expect(ensureEnvFile(target, example)).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('OPENROUTER_API_KEY=mine\n');
  });
});

describe('isStale', () => {
  it('is stale with no build at all', () => {
    const dir = makeTempDir();
    write(dir, 'pkg/src/app.tsx', 60);
    expect(isStale(path.join(dir, 'pkg/dist/index.html'), [path.join(dir, 'pkg')])).toBe(true);
  });

  it('is fresh when the build is newer than every input', () => {
    const dir = makeTempDir();
    write(dir, 'pkg/src/app.tsx', 60);
    write(dir, 'shared/util.ts', 60);
    const output = write(dir, 'pkg/dist/index.html', 10);
    expect(isStale(output, [path.join(dir, 'pkg'), path.join(dir, 'shared')])).toBe(false);
  });

  it('is stale when a nested input, or one in another package, changed after the build', () => {
    const dir = makeTempDir();
    write(dir, 'pkg/src/app.tsx', 60);
    const output = write(dir, 'pkg/dist/index.html', 30);
    write(dir, 'shared/deep/util.ts', 5);
    expect(isStale(output, [path.join(dir, 'pkg'), path.join(dir, 'shared')])).toBe(true);
  });

  it('reads no change inside node_modules or the build itself as a new input', () => {
    const dir = makeTempDir();
    write(dir, 'pkg/src/app.tsx', 60);
    const output = write(dir, 'pkg/dist/index.html', 30);
    write(dir, 'pkg/dist/assets/app.js', 5);
    write(dir, 'pkg/node_modules/.vite/deps.json', 5);
    expect(isStale(output, [path.join(dir, 'pkg')])).toBe(false);
  });

  it('skips an input that does not exist, such as a lockfile not yet written', () => {
    const dir = makeTempDir();
    write(dir, 'pkg/src/app.tsx', 60);
    const output = write(dir, 'pkg/dist/index.html', 30);
    expect(isStale(output, [path.join(dir, 'pkg'), path.join(dir, 'pnpm-lock.yaml')])).toBe(false);
  });
});
