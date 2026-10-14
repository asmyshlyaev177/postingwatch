import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claimStore, releaseStore } from '#src/store-lock.js';

const MODULE = path.resolve(import.meta.dirname, '../src/store-lock.ts');
const dirs: string[] = [];
const children: ChildProcess[] = [];

function tempStore(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-lock-'));
  dirs.push(dir);
  return dir;
}

/** Another API's process, holding `dir` until it is killed. */
async function holdInChild(dir: string): Promise<ChildProcess> {
  const script = `
    const { claimStore } = await import(${JSON.stringify(MODULE)});
    console.log(claimStore(${JSON.stringify(dir)}).ok ? 'held' : 'refused');
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  children.push(child);
  const said = await new Promise<string>((resolve) => {
    child.stdout?.once('data', (chunk) => resolve(String(chunk).trim()));
  });
  expect(said).toBe('held');
  return child;
}

afterEach(() => {
  releaseStore();
  for (const child of children.splice(0)) child.kill('SIGKILL');
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('claimStore', () => {
  it('refuses a store another process holds, and names that process', async () => {
    const dir = tempStore();
    const child = await holdInChild(dir);
    expect(claimStore(dir)).toEqual({ ok: false, holderPid: child.pid });
  });

  // A pid file outlives a crash; the OS lock goes with the process, however it ends.
  it('takes the store once its holder is gone, even killed outright', async () => {
    const dir = tempStore();
    const child = await holdInChild(dir);
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await exited;
    expect(claimStore(dir)).toEqual({ ok: true });
  });

  it('keeps separate stores apart', async () => {
    await holdInChild(tempStore());
    expect(claimStore(tempStore())).toEqual({ ok: true });
  });
});
