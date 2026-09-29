import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
// A URL, not a path: Windows' `import()` rejects a bare C:\ path.
const STORE_LOCK = pathToFileURL(
  path.join(REPO_ROOT, 'packages', 'core', 'src', 'store-lock.ts'),
).href;
const dirs: string[] = [];
const children: ChildProcess[] = [];

/** Resolves once the child has exited: Windows refuses to delete a lock file still open. */
function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    child.kill();
  });
}

afterEach(async () => {
  await Promise.all(children.splice(0).map(stopChild));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-restore-'));
  dirs.push(dir);
  return dir;
}

/** An API's hold on the store, in a process of its own, until the test ends. */
async function holdStore(dataDir: string): Promise<ChildProcess> {
  const script = `
    const { claimStore } = await import(${JSON.stringify(STORE_LOCK)});
    console.log(claimStore(${JSON.stringify(dataDir)}).ok ? 'held' : 'refused');
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.push(child);
  const answer = await new Promise<string>((resolve) => {
    child.stdout!.once('data', (chunk: Buffer) => resolve(chunk.toString().trim()));
    child.once('close', (code) => resolve(`exited with ${code}`));
  });
  expect(answer).toBe('held');
  return child;
}

function runRestore(
  archive: string,
  env: Record<string, string>,
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/restore.ts', archive], {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
  });
}

describe('pnpm restore', () => {
  it('refuses while an API holds the store, wherever JOBBOT_API_URL points', async () => {
    const dir = makeTempDir();
    const holder = await holdStore(dir);
    const archive = path.join(dir, 'jobbot-20260101-000000.db.gz');
    fs.writeFileSync(archive, 'not a backup');

    const run = await runRestore(archive, {
      DATA_DIR: dir,
      ENV_FILE: path.join(dir, 'none.env'),
      SETTINGS_FILE: path.join(dir, 'none.jsonc'),
      // Nothing listens here: the refusal must come from the lock, not from asking an address.
      JOBBOT_API_URL: 'http://127.0.0.1:9',
    });

    expect(run.out).toContain(`pid ${holder.pid}`);
    expect(run.out).toContain('stop it first');
    expect(run.code).toBe(1);
  }, 30_000);
});
