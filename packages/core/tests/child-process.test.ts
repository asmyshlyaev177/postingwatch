import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CLI_SOURCE, getCommandArgv, getTsxLoader, spawnNodeChild } from '#src/child-process.js';
import type { ChildEnd, ChildStream } from '#src/child-process.js';

// Real processes: the helper is the one spawn every API child and the e2e harness go through, and
// what it has to get right is the lifecycle, not the argv. Each fake lives 60 s at most.
const CHATTY = `
  console.log('out one');
  console.error('err one');
  process.stdout.write('out two\\n', () => process.exit(3));
`;
const SLEEPER = `
  console.log('up ' + process.pid);
  setTimeout(() => {}, 60_000);
`;

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const firstLine = (lines: string[]): Promise<string> =>
  new Promise((resolve) => {
    const tick = (): void => {
      if (lines.length) resolve(lines[0]);
      else setTimeout(tick, 20);
    };
    tick();
  });

describe('getCommandArgv', () => {
  it('names the tsx loader as a file URL', () => {
    expect(getTsxLoader()).toMatch(/^file:.*tsx\/dist\/loader\.mjs$/);
  });

  it('runs the CLI source under tsx from a .ts module', () => {
    expect(getCommandArgv('fetcher', ['x'])).toEqual([
      '--import',
      getTsxLoader(),
      CLI_SOURCE,
      'fetcher',
      'x',
    ]);
  });

  // The bundle has no tsx beside it, and is itself the CLI.
  it('runs the bundle itself from a bundled module', () => {
    const bundle = path.resolve('dist', 'postingwatch.mjs');
    expect(getCommandArgv('browser', ['https://a.example/'], pathToFileURL(bundle).href)).toEqual([
      bundle,
      'browser',
      'https://a.example/',
    ]);
  });

  // Bun keeps a compiled module's .ts path, and execPath is already the CLI.
  it('passes a compiled executable the command alone', () => {
    const source = pathToFileURL(path.resolve('src', 'child-process.ts')).href;
    expect(getCommandArgv('fetcher', ['x'], source, true)).toEqual(['fetcher', 'x']);
  });
});

describe('spawnNodeChild', () => {
  it('delivers both streams a line at a time, then the exit code', async () => {
    const lines: Array<[string, ChildStream]> = [];
    const ends: ChildEnd[] = [];
    const child = spawnNodeChild({
      argv: ['-e', CHATTY],
      cwd: process.cwd(),
      onLine: (line, stream) => lines.push([line, stream]),
      onEnd: (end) => ends.push(end),
    });

    const end = await child.closed;
    expect(end).toEqual({ code: 3, signal: null });
    expect(ends).toEqual([end]);
    expect(lines.filter(([, s]) => s === 'stdout').map(([l]) => l)).toEqual(['out one', 'out two']);
    expect(lines.filter(([, s]) => s === 'stderr').map(([l]) => l)).toEqual(['err one']);
  });

  it('kill() resolves once the process is gone', async () => {
    const seen: string[] = [];
    const child = spawnNodeChild({
      argv: ['-e', SLEEPER],
      cwd: process.cwd(),
      onLine: (line) => seen.push(line),
    });
    const pid = Number((await firstLine(seen)).split(' ')[1]);
    expect(pid).toBe(child.pid);
    expect(isAlive(pid)).toBe(true);

    const end = await child.kill();

    expect(isAlive(pid)).toBe(false);
    // Windows has no signals: taskkill ends the process with exit code 1.
    if (process.platform !== 'win32') expect(end.signal).toBe('SIGTERM');
  });

  it('throws from kill() once the process has ended, so a stop can say it failed', async () => {
    const child = spawnNodeChild({ argv: ['-e', ''], cwd: process.cwd() });
    await child.closed;

    expect(() => child.kill()).toThrow();
  });

  it('reports a command that never started through onEnd, once', async () => {
    const ends: ChildEnd[] = [];
    const child = spawnNodeChild({
      command: 'fetcher',
      cwd: '/nonexistent-dir-for-spawn',
      onEnd: (end) => ends.push(end),
    });
    const end = await child.closed;
    expect(end.error).toBeInstanceOf(Error);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ends).toHaveLength(1);
  });
});
