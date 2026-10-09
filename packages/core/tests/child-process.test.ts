import { describe, it, expect } from 'vitest';
import { spawnTsxChild, TSX_LOADER } from '#src/child-process.js';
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

describe('spawnTsxChild', () => {
  it('names the tsx loader as a file URL', () => {
    expect(TSX_LOADER).toMatch(/^file:.*tsx\/dist\/loader\.mjs$/);
  });

  it('delivers both streams a line at a time, then the exit code', async () => {
    const lines: Array<[string, ChildStream]> = [];
    const ends: ChildEnd[] = [];
    const child = spawnTsxChild({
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
    const child = spawnTsxChild({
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
    const child = spawnTsxChild({ argv: ['-e', ''], cwd: process.cwd() });
    await child.closed;

    expect(() => child.kill()).toThrow();
  });

  it('reports a command that never started through onEnd, once', async () => {
    const ends: ChildEnd[] = [];
    const child = spawnTsxChild({
      script: 'nothing.ts',
      cwd: '/nonexistent-dir-for-spawn',
      onEnd: (end) => ends.push(end),
    });
    const end = await child.closed;
    expect(end.error).toBeInstanceOf(Error);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ends).toHaveLength(1);
  });
});
