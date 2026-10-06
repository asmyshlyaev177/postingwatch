// `pnpm shortcut`, Windows and macOS: a JobBot shortcut on the desktop that opens a terminal running
// `pnpm start` in this checkout. The first `pnpm start` adds it; this command adds it again.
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
  // /k keeps the window open after jobbot exits, so an error stays on screen.
  "$link.Arguments = '/k title JobBot && pnpm start'",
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
  return [
    '#!/bin/sh',
    "printf '\\033]0;JobBot\\007'",
    `cd ${quoteForShell(root)} && exec pnpm start`,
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

const CREATORS: Partial<Record<NodeJS.Platform, (folder: string | undefined) => string | null>> = {
  win32: createWindowsShortcut,
  darwin: createMacShortcut,
};

/** Windows and macOS: writes the shortcut into `folder`, the desktop by default, and returns its
 *  path. JOBBOT_SHORTCUT_DIR moves it, which keeps a test's first run off the real desktop. */
export function createDesktopShortcut(
  folder = process.env.JOBBOT_SHORTCUT_DIR,
  platform: NodeJS.Platform = process.platform,
): string | null {
  return CREATORS[platform]?.(folder) ?? null;
}

function main(): void {
  if (!CREATORS[process.platform]) {
    console.log(
      '[shortcut] only Windows and macOS get a desktop shortcut; start jobbot with pnpm start',
    );
    return;
  }
  const link = createDesktopShortcut();
  if (!link) {
    process.exitCode = 1;
    return;
  }
  console.log(`[shortcut] added ${link}: it opens a terminal that runs pnpm start`);
}

if (isMainModule(import.meta.url)) main();
