// `pnpm shortcut`, Windows only: a JobBot shortcut on the desktop that opens a terminal running
// `pnpm start` in this checkout. The first `pnpm start` adds it; this command adds it again.
import { spawnSync } from 'node:child_process';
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

/** Windows only: writes JobBot.lnk into `folder`, the desktop by default, and returns its path.
 *  JOBBOT_SHORTCUT_DIR moves it, which keeps a test's first run off the real desktop. */
export function createDesktopShortcut(
  folder = process.env.JOBBOT_SHORTCUT_DIR,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== 'win32') return null;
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

function main(): void {
  if (process.platform !== 'win32') {
    console.log('[shortcut] only Windows gets a desktop shortcut; start jobbot with pnpm start');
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
