import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '@jobbot/core/paths';
import { POWERSHELL } from '@jobbot/core/windows-programs';
import { createDesktopShortcut } from '../scripts/desktop-shortcut.js';

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-shortcut-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** The shortcut's target, arguments and start folder, read through the COM object Explorer uses. */
function readShortcut(link: string): string[] {
  const script =
    '$l = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LINK); ' +
    "[Console]::Out.WriteLine(($l.TargetPath, $l.Arguments, $l.WorkingDirectory) -join '|')";
  const read = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, LINK: link },
    encoding: 'utf8',
  });
  return read.stdout.trim().split('|');
}

describe('createDesktopShortcut', () => {
  it('writes nothing outside Windows', () => {
    const dir = makeTempDir();

    expect(createDesktopShortcut(dir, 'linux')).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.runIf(process.platform === 'win32')(
    'opens a terminal that runs pnpm start in this checkout',
    () => {
      const dir = makeTempDir();

      const link = createDesktopShortcut(dir);

      expect(link).toBe(path.join(dir, 'JobBot.lnk'));
      const [target, args, startIn] = readShortcut(link ?? '');
      expect(target?.toLowerCase()).toBe(process.env.ComSpec?.toLowerCase());
      expect(args).toBe('/k title JobBot && pnpm start');
      expect(startIn).toBe(repoRoot);
    },
    60_000,
  );
});
