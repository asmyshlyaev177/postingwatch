import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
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
    // The launcher names the closer by its place in the checkout.
    expect(fs.existsSync(path.join(repoRoot, 'scripts', 'close-terminal-window.jxa'))).toBe(true);
  });

  // Windows cannot run a shebang script, and the launcher only ever runs on macOS.
  describe.skipIf(process.platform === 'win32')('the macOS launcher', () => {
    /** Runs a launcher over stand-ins for pnpm, which ends with the shell line `end`, and
     *  osascript, which writes its arguments to `calls`, one per line. */
    function runLauncher(end: string): {
      run: SpawnSyncReturns<string>;
      root: string;
      calls: string;
    } {
      const bin = makeTempDir();
      const calls = path.join(bin, 'osascript-calls');
      fs.writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\necho "$(pwd)|$*"\n${end}\n`, {
        mode: 0o755,
      });
      fs.writeFileSync(
        path.join(bin, 'osascript'),
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${calls}'\n`,
        {
          mode: 0o755,
        },
      );
      const root = path.join(makeTempDir(), "Bob's jobbot $HOME");
      fs.mkdirSync(root);
      const launcher = path.join(makeTempDir(), 'JobBot.command');
      fs.writeFileSync(launcher, getMacLauncher(root), { mode: 0o755 });

      const run = spawnSync(launcher, {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8',
      });
      return { run, root, calls };
    }

    it('starts jobbot whatever the checkout folder is called', () => {
      const { run, root } = runLauncher('exit 0');

      // The escape sequence titles the Terminal window JobBot.
      expect(run.stdout).toBe(`\x1b]0;JobBot\x07${root}|start --open\n`);
    });

    it.each([
      ['a clean exit, as when jobbot was running already', 'exit 0'],
      // Ctrl+C reaches the launcher as well as jobbot, which then exits on its own terms.
      ['a stop with Ctrl+C', 'kill -INT $PPID; exit 130'],
    ])('closes its window after %s', async (_, end) => {
      const { root, calls } = runLauncher(end);

      await vi.waitFor(() =>
        expect(fs.readFileSync(calls, 'utf8').split('\n').slice(0, 3)).toEqual([
          '-l',
          'JavaScript',
          path.posix.join(root, 'scripts', 'close-terminal-window.jxa'),
        ]),
      );
    });

    it('keeps its window, with the error in it, when jobbot fails', async () => {
      const { run, calls } = runLauncher('exit 1');

      expect(run.status).toBe(1);
      // Long enough for a closer started in the background to have written its call.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(fs.existsSync(calls)).toBe(false);
    });
  });

  it.runIf(process.platform === 'win32')(
    'opens a terminal that runs pnpm start --open in this checkout, closed on a clean exit',
    () => {
      const dir = makeTempDir();

      const link = createDesktopShortcut(dir);

      expect(link).toBe(path.join(dir, 'JobBot.lnk'));
      const [target, args, startIn] = readShortcut(link ?? '');
      expect(target?.toLowerCase()).toBe(process.env.ComSpec?.toLowerCase());
      expect(args).toBe('/k title JobBot && pnpm start --open && exit');
      expect(startIn).toBe(repoRoot);
    },
    60_000,
  );
});
