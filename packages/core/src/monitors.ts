import { execFileSync } from 'node:child_process';

export interface Monitor {
  index: number;
  name: string;
  width: number;
  height: number;
  x: number;
  y: number;
}

/** A data line is ` 2: +*HDMI-A-1 1920/597x1080/336+0+367  HDMI-A-1`, geometry `W/mmWxH/mmH+X+Y`. */
export function parseXrandrMonitors(output: string): Monitor[] {
  const monitors: Monitor[] = [];
  for (const line of output.split('\n')) {
    const m = line.match(/^\s*(\d+):\s+\+\*?(\S+)\s+(\d+)\/\d+x(\d+)\/\d+\+(-?\d+)\+(-?\d+)/);
    if (!m) continue;
    monitors.push({
      index: Number(m[1]),
      name: m[2],
      width: Number(m[3]),
      height: Number(m[4]),
      x: Number(m[5]),
      y: Number(m[6]),
    });
  }
  return monitors;
}

export interface MonitorList {
  monitors: Monitor[];
  /** Why the list is empty, or why SEARCH_MONITOR does nothing here; null when neither. */
  note: string | null;
}

interface MonitorDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** `xrandr --listmonitors`, throwing when the tool is missing. */
  runXrandr: () => string;
}

// Under Xwayland xrandr warns on stderr; the listing on stdout is what counts.
const runXrandr = (): string =>
  execFileSync('xrandr', ['--listmonitors'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

/** The monitors SEARCH_MONITOR can name, read the way the fetcher pins the sweep window. */
export function listMonitors(deps: Partial<MonitorDeps> = {}): MonitorList {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  if (platform !== 'linux') {
    return {
      monitors: [],
      note: 'Windows and macOS open the window where you last left it; the setting is not used.',
    };
  }
  if (!env.DISPLAY) {
    return {
      monitors: [],
      note: 'No X server (DISPLAY is unset), so the window cannot be pinned.',
    };
  }
  let monitors: Monitor[];
  try {
    monitors = parseXrandrMonitors((deps.runXrandr ?? runXrandr)());
  } catch {
    return {
      monitors: [],
      note: 'xrandr is not installed; it is the tool that names the monitors.',
    };
  }
  if (env.HYPRLAND_INSTANCE_SIGNATURE) {
    return {
      monitors,
      note: 'Hyprland places the window by its own rule, so the setting is ignored there.',
    };
  }
  return { monitors, note: monitors.length === 0 ? 'xrandr lists no monitor.' : null };
}
