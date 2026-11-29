import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '@postingwatch/core/paths';
import { POWERSHELL } from '@postingwatch/core/windows-programs';
import {
  createDesktopShortcut,
  getLinuxDesktopEntry,
  getMacLauncher,
  quoteForDesktopExec,
} from '../scripts/desktop-shortcut.js';

const dirs: string[] = [];

const hasCommand = (name: string): boolean =>
  spawnSync('sh', ['-c', `command -v ${name}`], { stdio: 'ignore' }).status === 0;

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-shortcut-'));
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
  it('writes nothing on a system with no shortcut of its own', () => {
    const dir = makeTempDir();

    expect(createDesktopShortcut(dir, 'freebsd')).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('gives Linux an app menu entry that runs the launcher in a terminal', () => {
    const dir = makeTempDir();

    const entry = createDesktopShortcut(dir, 'linux');

    expect(entry).toBe(path.join(dir, 'postingwatch.desktop'));
    const text = fs.readFileSync(entry ?? '', 'utf8');
    expect(text).toBe(getLinuxDesktopEntry(repoRoot));
    expect(text).toContain('\nTerminal=true\n');
    const launcher = path.join(repoRoot, 'scripts', 'launch-linux.sh');
    expect(text).toContain(`\nExec=${quoteForDesktopExec(launcher)}\n`);
    if (process.platform !== 'win32') expect(fs.statSync(launcher).mode & 0o111).not.toBe(0);
  });

  it.runIf(process.platform === 'linux' && hasCommand('desktop-file-validate'))(
    'writes an entry the freedesktop validator accepts',
    () => {
      const entry = createDesktopShortcut(makeTempDir(), 'linux') ?? '';

      const run = spawnSync('desktop-file-validate', [entry], { encoding: 'utf8' });

      expect(run.stdout + run.stderr).toBe('');
      expect(run.status).toBe(0);
    },
  );

  // GLib parses Exec for GNOME and Cinnamon, so its reading is the one the quoting must survive.
  it.runIf(process.platform === 'linux' && hasCommand('gio'))(
    'quotes a launcher path that holds a space, quotes, $, a backtick and a backslash',
    async () => {
      const dir = path.join(makeTempDir(), 'Bob\'s "postingwatch" $HOME `x` \\ y');
      fs.mkdirSync(dir);
      const marker = path.join(makeTempDir(), 'ran');
      const script = path.join(dir, 'launch.sh');
      fs.writeFileSync(script, `#!/bin/sh\necho "$0" > '${marker}'\n`, { mode: 0o755 });
      const entry = path.join(makeTempDir(), 'test.desktop');
      const exec = `Exec=${quoteForDesktopExec(script)}`;
      fs.writeFileSync(entry, `[Desktop Entry]\nType=Application\nName=Test\n${exec}\n`);

      const run = spawnSync('gio', ['launch', entry], { encoding: 'utf8' });

      expect(run.stderr).toBe('');
      await vi.waitFor(() => expect(fs.readFileSync(marker, 'utf8')).toBe(`${script}\n`));
    },
  );

  it('gives macOS an executable PostingWatch.command, the file type Finder opens in Terminal', () => {
    const dir = makeTempDir();

    const link = createDesktopShortcut(dir, 'darwin');

    expect(link).toBe(path.join(dir, 'PostingWatch.command'));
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
      const root = path.join(makeTempDir(), "Bob's PostingWatch $HOME");
      fs.mkdirSync(root);
      const launcher = path.join(makeTempDir(), 'PostingWatch.command');
      fs.writeFileSync(launcher, getMacLauncher(root), { mode: 0o755 });

      const run = spawnSync(launcher, {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        encoding: 'utf8',
      });
      return { run, root, calls };
    }

    it('starts PostingWatch whatever the checkout folder is called', () => {
      const { run, root } = runLauncher('exit 0');

      // The escape sequence titles the Terminal window PostingWatch.
      expect(run.stdout).toBe(`\x1b]0;PostingWatch\x07${root}|start --open\n`);
    });

    it.each([
      ['a clean exit, as when PostingWatch was running already', 'exit 0'],
      // Ctrl+C reaches the launcher as well as PostingWatch, which then exits on its own terms.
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

    it('keeps its window, with the error in it, when PostingWatch fails', async () => {
      const { run, calls } = runLauncher('exit 1');

      expect(run.status).toBe(1);
      // Long enough for a closer started in the background to have written its call.
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(fs.existsSync(calls)).toBe(false);
    });
  });

  describe.runIf(process.platform === 'linux')('the Linux launcher', () => {
    /** Runs a copy of launch-linux.sh inside a checkout with an awkward name, over a stand-in for
     *  pnpm that ends with the shell line `end` and an nvm that writes its calls to `nvmCalls`. */
    function runLinuxLauncher(end: string, input = '') {
      const bin = makeTempDir();
      fs.writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\necho "$(pwd)|$*"\n${end}\n`, {
        mode: 0o755,
      });
      const nvmDir = makeTempDir();
      const nvmCalls = path.join(nvmDir, 'calls');
      fs.writeFileSync(path.join(nvmDir, 'nvm.sh'), `nvm() { echo "$*" >> '${nvmCalls}'; }\n`);
      const root = path.join(makeTempDir(), "Bob's PostingWatch $HOME");
      fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
      const launcher = path.join(root, 'scripts', 'launch-linux.sh');
      fs.copyFileSync(path.join(repoRoot, 'scripts', 'launch-linux.sh'), launcher);
      fs.chmodSync(launcher, 0o755);

      const run = spawnSync(launcher, {
        // The launcher puts PNPM_HOME first on PATH, so the host's own pnpm would shadow the stub.
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          NVM_DIR: nvmDir,
          PNPM_HOME: bin,
        },
        input,
        encoding: 'utf8',
      });
      return { run, root, nvmCalls };
    }

    it('starts PostingWatch in its checkout with the Node that .nvmrc names', () => {
      const { run, root, nvmCalls } = runLinuxLauncher('exit 0');

      expect(run.stdout).toBe(`\x1b]0;PostingWatch\x07${root}|start --open\n`);
      expect(fs.readFileSync(nvmCalls, 'utf8')).toBe('use --silent\n');
      expect(run.status).toBe(0);
    });

    // A menu starts no login shell, so the profile line pnpm's installer wrote is never read.
    it('finds pnpm where its own installer put it, with no nvm and no pnpm on PATH', () => {
      const dataHome = makeTempDir();
      const pnpmBin = path.join(dataHome, 'pnpm', 'bin');
      fs.mkdirSync(pnpmBin, { recursive: true });
      fs.writeFileSync(path.join(pnpmBin, 'pnpm'), '#!/bin/sh\necho "installed|$*"\n', {
        mode: 0o755,
      });
      const root = makeTempDir();
      fs.mkdirSync(path.join(root, 'scripts'));
      const launcher = path.join(root, 'scripts', 'launch-linux.sh');
      fs.copyFileSync(path.join(repoRoot, 'scripts', 'launch-linux.sh'), launcher);

      const run = spawnSync('bash', [launcher], {
        env: { HOME: makeTempDir(), PATH: '/usr/bin:/bin', XDG_DATA_HOME: dataHome },
        encoding: 'utf8',
      });

      expect(run.stdout).toBe('\x1b]0;PostingWatch\x07installed|start --open\n');
      expect(run.status).toBe(0);
    });

    it('ends at once after a stop with Ctrl+C, so the terminal closes', () => {
      const { run } = runLinuxLauncher('kill -INT $PPID; exit 130');

      expect(run.stdout).not.toContain('Press Enter');
      expect(run.status).toBe(0);
    });

    it('keeps its window, with the error in it, until Enter when PostingWatch fails', () => {
      const { run } = runLinuxLauncher('exit 3', '\n');

      expect(run.stdout).toContain('PostingWatch stopped with an error (exit 3). Press Enter');
      expect(run.status).toBe(3);
    });
  });

  it.runIf(process.platform === 'win32')(
    'opens a terminal that runs pnpm start --open in this checkout, closed on a clean exit',
    () => {
      const dir = makeTempDir();

      const link = createDesktopShortcut(dir);

      expect(link).toBe(path.join(dir, 'PostingWatch.lnk'));
      const [target, args, startIn] = readShortcut(link ?? '');
      expect(target?.toLowerCase()).toBe(process.env.ComSpec?.toLowerCase());
      expect(args).toBe('/k title PostingWatch && pnpm start --open && exit');
      expect(startIn).toBe(repoRoot);
    },
    60_000,
  );
});
