import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { log } from '@jobbot/core/debug';
import { POWERSHELL } from '@jobbot/core/windows-programs';

/** A monitor's work area, the part the taskbar leaves free, in Windows desktop coordinates. */
const workAreaSchema = z.object({
  device: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type WorkArea = z.infer<typeof workAreaSchema>;

const HELPER = fileURLToPath(new URL('./console-monitor.ps1', import.meta.url));
// PowerShell's start plus the compile of its C# took about 1 s on the Windows 11 VM (2026-10-06).
const HELPER_TIMEOUT_MS = 15_000;
const execFileAsync = promisify(execFile);

/** The helper's one JSON line, or null: it prints nothing when no window shows the console. */
export function parseWorkArea(stdout: string): WorkArea | null {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return null;
  }
  const parsed = workAreaSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Windows only: the work area of the monitor showing the console that process `pid` runs in. */
export async function findConsoleWorkArea(pid: number): Promise<WorkArea | null> {
  const helperArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
  try {
    const { stdout } = await execFileAsync(
      POWERSHELL,
      [...helperArgs, '-File', HELPER, '-ProcessId', String(pid)],
      { windowsHide: true, timeout: HELPER_TIMEOUT_MS },
    );
    const area = parseWorkArea(stdout);
    if (!area) log(`[browser] no window shows the console of pid ${pid}`, 'debug');
    return area;
  } catch (err) {
    log(
      `[browser] could not find the monitor of jobbot's terminal: ${err instanceof Error ? err.message : String(err)}`,
      'warn',
    );
    return null;
  }
}
