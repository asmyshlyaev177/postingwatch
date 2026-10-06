import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '@jobbot/core/paths';
import { POWERSHELL } from '@jobbot/core/windows-programs';
import { createDesktopShortcut, getMacLauncher } from '../scripts/desktop-shortcut.js';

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
  it('writes nothing outside Windows and macOS', () => {
    const dir = makeTempDir();

    expect(createDesktopShortcut(dir, 'linux')).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('gives macOS an executable JobBot.command, the file type Finder opens in Terminal', () => {
    const dir = makeTempDir();

    const link = createDesktopShortcut(dir, 'darwin');

    expect(link).toBe(path.join(dir, 'JobBot.command'));
    expect(fs.readFileSync(link ?? '', 'utf8')).toBe(getMacLauncher(repoRoot));
    if (process.platform !== 'win32') expect(fs.statSync(link ?? '').mode & 0o777).toBe(0o755);
  });

  // Windows cannot run a shebang script, and the launcher only ever runs on macOS.
  it.skipIf(process.platform === 'win32')(
    'starts jobbot from a macOS launcher whatever the checkout folder is called',
    () => {
      const bin = makeTempDir();
      fs.writeFileSync(path.join(bin, 'pnpm'), '#!/bin/sh\necho "$(pwd)|$*"\n', { mode: 0o755 });
      const root = path.join(makeTempDir(), "Bob's jobbot $HOME");
      fs.mkdirSync(root);
      const launcher = path.join(makeTempDir(), 'JobBot.command');
      fs.writeFileSync(launcher, getMacLauncher(root), { mode: 0o755 });

      const run = spawnSync(launcher, {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8',
      });

      // The escape sequence titles the Terminal window JobBot.
      expect(run.stdout).toBe(`\x1b]0;JobBot\x07${root}|start\n`);
    },
  );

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
