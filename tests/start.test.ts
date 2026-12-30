import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { RUNDLL32 } from '@postingwatch/core/windows-programs';
import { isStale } from '../scripts/bundle-freshness.js';
import { getUrlOpener } from '../scripts/start.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SHORTCUT_FILES: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'PostingWatch.lnk',
  darwin: 'PostingWatch.command',
  linux: 'postingwatch.desktop',
};
const dirs: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-start-'));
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
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'scripts/postingwatch.ts', 'start', ...args],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PORTLESS: '',
          POSTINGWATCH_API_URL: '',
          // Unset, a first start on a machine with Podman and a GPU builds the container's image.
          BROWSER_CONTAINER: 'off',
          ...env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
  });
}

describe('pnpm start', () => {
  it('stands down beside an API that already answers, writing nothing', async () => {
    const dir = makeTempDir();
    const port = await startFakeApi();
    const settingsFile = path.join(dir, 'settings.jsonc');

    const run = await runStart({
      SETTINGS_FILE: settingsFile,
      DATA_DIR: path.join(dir, 'data'),
      POSTINGWATCH_SHORTCUT_DIR: makeTempDir(),
      API_HOST: '127.0.0.1',
      DASHBOARD_PORT: String(port),
    });

    expect(run.out).toContain(`an API already answers at http://127.0.0.1:${port}`);
    expect(run.code).toBe(0);
    // The API writes the settings file once it holds the store; this run started none.
    expect(fs.existsSync(settingsFile)).toBe(false);
    expect(fs.existsSync(path.join(dir, 'data'))).toBe(false);
  }, 30_000);

  // Only Linux finds its opener on PATH, where a stand-in can take its place.
  it.runIf(process.platform === 'linux')(
    'opens the dashboard in the default browser when the shortcut asks, even with PostingWatch running',
    async () => {
      const dir = makeTempDir();
      const port = await startFakeApi();
      const opened = path.join(dir, 'opened');
      fs.writeFileSync(path.join(dir, 'xdg-open'), `#!/bin/sh\necho "$*" > '${opened}'\n`, {
        mode: 0o755,
      });

      await runStart(
        {
          SETTINGS_FILE: path.join(dir, 'settings.jsonc'),
          DATA_DIR: path.join(dir, 'data'),
          POSTINGWATCH_SHORTCUT_DIR: makeTempDir(),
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

  it('with --prepare installs what a fetch needs and exits without starting an API', async () => {
    const dir = makeTempDir();
    const port = await startFakeApi();
    const settingsFile = path.join(dir, 'settings.jsonc');

    const run = await runStart(
      {
        SETTINGS_FILE: settingsFile,
        DATA_DIR: path.join(dir, 'data'),
        POSTINGWATCH_SHORTCUT_DIR: makeTempDir(),
        API_HOST: '127.0.0.1',
        DASHBOARD_PORT: String(port),
      },
      ['--prepare'],
    );

    expect(run.out).toContain("checking the browser sidecar's Python packages");
    expect(run.out).not.toContain('already answers');
    expect(run.out).not.toContain('starting the API');
    expect(run.code).toBe(0);
    expect(fs.existsSync(settingsFile)).toBe(false);
  }, 120_000);

  // Only Linux runs the container; a stand-in podman records what it was asked.
  describe.runIf(process.platform === 'linux')('--prepare with the browsers in a container', () => {
    async function prepareWithPodman(buildExitCode: number) {
      const dir = makeTempDir();
      const asked = path.join(dir, 'asked');
      const script = `#!/bin/sh\necho "$*" >> '${asked}'\n[ "$1" = build ] && exit ${buildExitCode}\nexit 0\n`;
      fs.writeFileSync(path.join(dir, 'podman'), script, { mode: 0o755 });
      const run = await runStart(
        {
          SETTINGS_FILE: path.join(dir, 'settings.jsonc'),
          DATA_DIR: path.join(dir, 'data'),
          POSTINGWATCH_SHORTCUT_DIR: makeTempDir(),
          BROWSER_CONTAINER: 'amd',
          PATH: `${dir}:${process.env.PATH}`,
        },
        ['--prepare'],
      );
      return { ...run, asked: fs.readFileSync(asked, 'utf8') };
    }

    it('builds the image, so the first fetch does not wait on it', async () => {
      const run = await prepareWithPodman(0);

      expect(run.asked).toMatch(/^build .*-t postingwatch-browser /m);
      expect(run.code).toBe(0);
    }, 60_000);

    it('still ends well when the image does not build, saying so', async () => {
      const run = await prepareWithPodman(1);

      expect(run.out).toMatch(/WARNING: the image did not build/);
      expect(run.code).toBe(0);
    }, 60_000);
  });

  describe.runIf(SHORTCUT_FILES[process.platform])('the shortcut', () => {
    /** A start against its own settings file and desktop folder, beside a fake API, which it leaves be. */
    async function startWithDesktop(settingsFile: string): Promise<string> {
      const desktop = makeTempDir();
      await runStart({
        SETTINGS_FILE: settingsFile,
        DATA_DIR: path.join(path.dirname(settingsFile), 'data'),
        POSTINGWATCH_SHORTCUT_DIR: desktop,
        API_HOST: '127.0.0.1',
        DASHBOARD_PORT: String(await startFakeApi()),
      });
      return desktop;
    }

    it('adds the PostingWatch shortcut on the first run, the one with no settings file yet', async () => {
      const desktop = await startWithDesktop(path.join(makeTempDir(), 'settings.jsonc'));

      expect(fs.readdirSync(desktop)).toEqual([SHORTCUT_FILES[process.platform]]);
    }, 60_000);

    // A shortcut the user deleted stays deleted; `pnpm shortcut` brings it back.
    it('adds none on a later start', async () => {
      const settingsFile = path.join(makeTempDir(), 'settings.jsonc');
      fs.writeFileSync(settingsFile, '{}\n');

      const desktop = await startWithDesktop(settingsFile);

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
