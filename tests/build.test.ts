import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnNodeChild } from '@postingwatch/core/child-process';
import { repoRoot } from '@postingwatch/core/paths';
import { BUNDLE, getInputsFile, isBundleStale } from '../scripts/bundle-freshness.js';
import { buildBundle } from '../scripts/build.js';
import { freePort, quietEnv } from './e2e/harness.js';

// The bundle built and run by plain Node, with no tsx: a package esbuild cannot carry, or a path
// read beside a module, fails here rather than on a user's machine. Inside dist/, as `pnpm build`
// places it, so the repo root is found the same way.
let outDir: string;
let bundle: string;
let dataDir: string;

beforeAll(async () => {
  fs.mkdirSync(path.join(repoRoot, 'dist'), { recursive: true });
  outDir = fs.mkdtempSync(path.join(repoRoot, 'dist', 'test-'));
  dataDir = fs.mkdtempSync(path.join(outDir, 'data-'));
  bundle = path.join(outDir, 'postingwatch.mjs');
  await buildBundle(bundle);
}, 120_000);

afterAll(() => fs.rmSync(outDir, { recursive: true, force: true }));

/** `node <bundle> <args>` in the scratch settings, with every line it prints. */
function startBundle(args: string[], env: Record<string, string> = {}) {
  const lines: string[] = [];
  const child = spawnNodeChild({
    argv: [bundle, ...args],
    cwd: repoRoot,
    env: { ...process.env, ...quietEnv(dataDir), ...env },
    onLine: (line) => lines.push(line),
  });
  return { child, lines };
}

/** `postingwatch api` on a free port, with a wait for a line it prints. */
async function startApi() {
  const port = await freePort();
  const { child, lines } = startBundle(['api'], {
    DASHBOARD_PORT: String(port),
    API_HOST: '127.0.0.1',
  });
  const health = async () => (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  const indexOf = (text: string) => lines.findIndex((line) => line.includes(text));
  const waitForLine = (text: string) =>
    expect
      .poll(() => indexOf(text), { timeout: 30_000, message: lines.join('\n') })
      .toBeGreaterThan(-1);
  return { child, health, indexOf, waitForLine };
}

describe('the bundle', () => {
  // The vacuum and the due backup run in a `postingwatch upkeep` child, so the bundle must carry that
  // command too; this store has no archive yet, so a backup is due, and no vacuum on record.
  it('says it is starting while a child vacuums and backs up the store, then serves the API, and skips the vacuum on the next start', async () => {
    const first = await startApi();
    try {
      await first.waitForLine('[api] starting on');
      // The child is still loading the bundle: a node start is far longer than this request.
      expect(await first.health()).toEqual({ ok: true, starting: true });
      await first.waitForLine('[api] listening on');
      const { indexOf } = first;
      expect(indexOf('[db] vacuumed')).toBeGreaterThan(indexOf('[api] starting on'));
      expect(indexOf('[db] vacuumed')).toBeLessThan(indexOf('[api] listening on'));
      expect(indexOf('[backup]')).toBeGreaterThan(indexOf('[db] vacuumed'));
      expect(indexOf('[backup]')).toBeLessThan(indexOf('[api] listening on'));
      expect(await first.health()).toMatchObject({ ok: true, starting: false });
    } finally {
      await first.child.kill();
    }

    const next = await startApi();
    try {
      await next.waitForLine('[api] listening on');
      expect(next.indexOf('[db] vacuum not due')).toBeGreaterThan(-1);
      expect(next.indexOf('[db] vacuumed')).toBe(-1);
      expect(await next.health()).toMatchObject({ ok: true, starting: false });
    } finally {
      await next.child.kill();
    }
  }, 90_000);

  // With no API to report to, a run ends before any browser opens, once the whole fetcher has loaded.
  it('runs the fetcher, which stops on finding no API', async () => {
    const { child, lines } = startBundle(['fetcher'], {
      POSTINGWATCH_API_URL: `http://127.0.0.1:${await freePort()}`,
      JOB_SITES: 'https://jobs.example.invalid/',
    });
    const { code } = await child.closed;
    expect(lines.join('\n')).toContain('[fetch] Fatal error');
    expect(code).toBe(1);
  }, 60_000);

  it('names its commands when given none it knows', async () => {
    const { child, lines } = startBundle(['nope']);
    const { code } = await child.closed;
    expect(code).toBe(2);
    expect(lines.join('\n')).toContain(
      'usage: postingwatch <start|api|fetcher|browser|shortcut|upkeep>',
    );
  });
});

describe('freshness', () => {
  // The epoch, older than every input: an hour back made the bundle stale only within an hour of
  // the last source edit, so both tests failed on a tree nobody had touched that day.
  const backdate = (file: string): void => {
    fs.utimesSync(file, 0, 0);
  };

  it('is fresh right after a build', () => {
    expect(isBundleStale(repoRoot, bundle)).toBe(false);
  });

  it('lists the sources it was built from, and the lockfile', () => {
    const inputs: string[] = JSON.parse(fs.readFileSync(getInputsFile(bundle), 'utf8'));
    expect(inputs).toEqual(
      expect.arrayContaining([
        path.join('scripts', 'postingwatch.ts'),
        path.join('packages', 'fetcher', 'src', 'index.ts'),
        'pnpm-lock.yaml',
      ]),
    );
    expect(inputs.filter((input) => input.includes('node_modules'))).toEqual([]);
  });

  it('is stale once a source is newer than the bundle, or the list is gone', () => {
    const copy = path.join(outDir, 'old.mjs');
    fs.copyFileSync(bundle, copy);
    fs.copyFileSync(getInputsFile(bundle), getInputsFile(copy));
    expect(isBundleStale(repoRoot, copy)).toBe(false);
    backdate(copy);
    expect(isBundleStale(repoRoot, copy)).toBe(true);
    fs.rmSync(getInputsFile(copy));
    expect(isBundleStale(repoRoot, path.join(outDir, 'missing.mjs'))).toBe(true);
  });

  // `pnpm start`: the real dist/postingwatch.mjs, made stale by its time alone, is rebuilt and then run.
  it('has pnpm start rebuild a stale bundle before running it', async () => {
    const real = path.join(repoRoot, BUNDLE);
    if (!fs.existsSync(real)) await buildBundle();
    backdate(real);
    const before = fs.statSync(real).mtimeMs;

    const lines: string[] = [];
    const child = spawnNodeChild({
      argv: [path.join(repoRoot, 'scripts', 'run.mjs'), 'nope'],
      cwd: repoRoot,
      onLine: (line) => lines.push(line),
    });
    const { code } = await child.closed;

    const output = lines.join('\n');
    expect(output).toContain(`[start] building ${BUNDLE}`);
    expect(output).toContain('usage: postingwatch <');
    expect(code).toBe(2);
    expect(fs.statSync(real).mtimeMs).toBeGreaterThan(before);
    expect(isBundleStale(repoRoot)).toBe(false);
  }, 120_000);
});
