import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '#src/config.js';
import { closeLog, startRun } from '#src/debug.js';

const HOUR_S = 3600;
const originalDataDir = config.dataDir;
let dir: string;

/** Writes `count` logs of `prefix`, oldest first, all older than the run under test. */
const seedLogs = (prefix: string, count: number): string[] => {
  const dayAgo = Date.now() / 1000 - 24 * HOUR_S;
  return Array.from({ length: count }, (_, i) => {
    const name = `${prefix}-seed-${String(i).padStart(2, '0')}.log`;
    const file = path.join(dir, name);
    fs.writeFileSync(file, '');
    fs.utimesSync(file, dayAgo + i * 60, dayAgo + i * 60);
    return name;
  });
};

const logsOf = (prefix: string): string[] =>
  fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${prefix}-`))
    .sort();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-debug-'));
  config.dataDir = dir;
});

afterEach(() => {
  closeLog();
  config.dataDir = originalDataDir;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('startRun', () => {
  it('keeps the newest 25 logs of its own prefix, the one it opened included', () => {
    const fetchLogs = seedLogs('fetch', 30);
    const apiLogs = seedLogs('api', 30);

    startRun('new', 'fetch');

    expect(logsOf('fetch')).toEqual([...fetchLogs.slice(-24), 'fetch-new.log'].sort());
    expect(logsOf('api')).toEqual(apiLogs);
  });
});
