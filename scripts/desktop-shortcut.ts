// `pnpm shortcut`: a JobBot shortcut that opens a terminal running `pnpm start --open` in this
// checkout, which also shows the dashboard: on the desktop on Windows and macOS, in the app menu on
// Linux. The first `pnpm start` adds it; this command adds it again.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '@jobbot/core/paths';
import { POWERSHELL } from '@jobbot/core/windows-programs';
import { isMainModule } from './is-main-module.js';

// The paths travel as environment variables, so no quote in a folder name can break the script.
// GetFolderPath follows a desktop that OneDrive has moved.
const SCRIPT = [
  "$folder = if ($env:JOBBOT_SHORTCUT_DIR) { $env:JOBBOT_SHORTCUT_DIR } else { [Environment]::GetFolderPath('Desktop') }",
  "$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $folder 'JobBot.lnk'))",
  '$link.TargetPath = $env:ComSpec',
  // /k keeps the window open after an error, so it stays on screen. A clean exit, as when jobbot
  // runs already and only the dashboard opens, closes it.
  "$link.Arguments = '/k title JobBot && pnpm start --open && exit'",
  '$link.WorkingDirectory = $env:JOBBOT_ROOT',
  "$link.Description = 'Starts jobbot in a terminal of its own'",
  '$link.Save()',
  '[Console]::Out.WriteLine($link.FullName)',
].join('; ');

function createWindowsShortcut(folder: string | undefined): string | null {
  const run = spawnSync(
    POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
    {
      env: { ...process.env, JOBBOT_ROOT: repoRoot, JOBBOT_SHORTCUT_DIR: folder ?? '' },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
    },
  );
  const link = run.stdout?.trim();
  if (run.status === 0 && link) return link;
  console.error(`[shortcut] ${run.error?.message ?? run.stderr?.trim() ?? 'PowerShell failed'}`);
  return null;
}

const quoteForShell = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** Terminal runs a .command file in a new window, from a login shell that has loaded nvm. The
 *  escape sequence titles that window. */
export function getMacLauncher(root: string): string {
  const closer = path.posix.join(root, 'scripts', 'close-terminal-window.jxa');
  return [
    '#!/bin/sh',
    "printf '\\033]0;JobBot\\007'",
    // Caught, so a stop with Ctrl+C ends this script too. Killed by it, the script would make zsh drop
    // Terminal's `; exit`, and the shell left running in the window holds up a shutdown.
    "trap 'stopped=1' INT",
    `cd ${quoteForShell(root)} && pnpm start --open`,
    'code=$?',
    // An error leaves the window open, so it stays on screen.
    '[ "$code" = 0 ] || [ -n "$stopped" ] || exit "$code"',
    // Otherwise, as when jobbot runs already and only the dashboard opens, the window closes once
    // this shell has ended, which is why the closer runs in the background.
    `nohup osascript -l JavaScript ${quoteForShell(closer)} "$(tty)" >/dev/null 2>&1 &`,
    '',
  ].join('\n');
}

function createMacShortcut(folder: string | undefined): string | null {
  const link = path.join(folder || path.join(os.homedir(), 'Desktop'), 'JobBot.command');
  try {
    fs.writeFileSync(link, getMacLauncher(repoRoot));
    // Finder refuses to open a .command file that is not executable.
    fs.chmodSync(link, 0o755);
    return link;
  } catch (err) {
    console.error(`[shortcut] ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** One Exec argument: quoted with its four special characters escaped, then the backslash escaped
 *  again for the file's string type (Desktop Entry spec, "Exec"). */
export const quoteForDesktopExec = (value: string): string =>
  `"${value.replace(/["`$\\]/g, '\\$&')}"`.replaceAll('\\', '\\\\');

// A line break cannot be written into an entry. `%` can, as `%%`, but GLib looks for the program
// before it unescapes that, so GNOME and Cinnamon never load such an entry.
const UNWRITABLE_IN_ENTRY = /[\n\r%]/;

/** Terminal=true has the desktop open its own terminal, the one place an error can be read. */
export function getLinuxDesktopEntry(root: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=JobBot',
    'Comment=Starts jobbot and opens its dashboard',
    `Exec=${quoteForDesktopExec(path.posix.join(root, 'scripts', 'launch-linux.sh'))}`,
    'Terminal=true',
    'Categories=Office;',
    '',
  ].join('\n');
}

function createLinuxShortcut(folder: string | undefined): string | null {
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  const dir = folder || path.join(dataHome, 'applications');
  if (UNWRITABLE_IN_ENTRY.test(repoRoot)) {
    console.error('[shortcut] no app menu entry: the checkout path holds a % or a line break');
    return null;
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    const entry = path.join(dir, 'jobbot.desktop');
    fs.writeFileSync(entry, getLinuxDesktopEntry(repoRoot));
    return entry;
  } catch (err) {
    console.error(`[shortcut] ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

const CREATORS: Partial<Record<NodeJS.Platform, (folder: string | undefined) => string | null>> = {
  win32: createWindowsShortcut,
  darwin: createMacShortcut,
  linux: createLinuxShortcut,
};

/** Writes the shortcut into `folder` (the desktop, or on Linux the app menu's folder) and returns
 *  its path. JOBBOT_SHORTCUT_DIR moves it, which keeps a test's first run off the real desktop. */
export function createDesktopShortcut(
  folder = process.env.JOBBOT_SHORTCUT_DIR,
  platform: NodeJS.Platform = process.platform,
): string | null {
  return CREATORS[platform]?.(folder) ?? null;
}

function main(): void {
  if (!CREATORS[process.platform]) {
    console.log(`[shortcut] ${process.platform} gets no shortcut; start jobbot with pnpm start`);
    return;
  }
  const link = createDesktopShortcut();
  if (!link) {
    process.exitCode = 1;
    return;
  }
  console.log(`[shortcut] added ${link}: it starts jobbot and opens the dashboard`);
}

if (isMainModule(import.meta.url)) main();
