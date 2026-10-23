/** Which browser the sidecar launches: Brave on every OS, whose fingerprint defences the stealth
 *  rests on. SeleniumBase stats the path rather than resolving it on PATH, so it is absolute. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '@postingwatch/core/config';

export interface BrowserLookup {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  /** BROWSER_PATH, or '' to look for Brave. */
  browserPath: string;
  isExecutable: (file: string) => boolean;
}

function isExecutableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

const isSet = (value: string | undefined): value is string => !!value;

/** Where Brave installs itself, per machine or per user. */
function getInstallPaths({ platform, env, home }: BrowserLookup): string[] {
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(isSet);
    return roots.map((root) =>
      path.win32.join(root, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    );
  }
  if (platform === 'darwin') {
    const folders = ['/Applications', ...(home ? [path.posix.join(home, 'Applications')] : [])];
    const binary = path.posix.join('Brave Browser.app', 'Contents', 'MacOS', 'Brave Browser');
    return folders.map((dir) => path.posix.join(dir, binary));
  }
  return ['/usr/bin/brave-browser'];
}

const COMMANDS: Partial<Record<NodeJS.Platform, string[]>> = { win32: ['brave.exe'], darwin: [] };
// Brave's own packages name it brave-browser; the AUR and snap name it brave.
const LINUX_COMMANDS = ['brave-browser', 'brave'];

function searchPath({ platform, env }: BrowserLookup): string[] {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  // A relative entry, the empty one included, names whatever folder the fetcher runs in, and the
  // sidecar runs from another.
  const dirs = (env.PATH ?? env.Path ?? '').split(pathApi.delimiter).filter(pathApi.isAbsolute);
  const commands = COMMANDS[platform] ?? LINUX_COMMANDS;
  return commands.flatMap((command) => dirs.map((dir) => pathApi.join(dir, command)));
}

const getLocalLookup = (): BrowserLookup => ({
  platform: process.platform,
  env: process.env,
  home: os.homedir(),
  browserPath: config.browserPath,
  isExecutable: isExecutableFile,
});

// Windows' X_OK only checks that the file exists, so a shortcut to Brave would pass here and then
// fail to launch.
const isUsableBrowserPath = ({ platform, browserPath, isExecutable }: BrowserLookup): boolean =>
  isExecutable(browserPath) && (platform !== 'win32' || /\.exe$/i.test(browserPath));

export function findBrowserBinary(lookup: BrowserLookup = getLocalLookup()): string | null {
  // Named, it is the only candidate: a typo must not hand the run to another browser and profile.
  if (lookup.browserPath) return isUsableBrowserPath(lookup) ? lookup.browserPath : null;
  return [...getInstallPaths(lookup), ...searchPath(lookup)].find(lookup.isExecutable) ?? null;
}

// Brave's own installers, checked on Windows and macOS VMs (2026-09-29): winget's Brave landed in the
// SYSTEM account's profile when run over SSH, and brew is not on every Mac.
const INSTALL_HINTS: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'Install it from https://brave.com/download/',
  darwin: 'Install it from https://brave.com/download/',
};

const getBraveInstallHint = (platform: NodeJS.Platform): string =>
  INSTALL_HINTS[platform] ?? 'Install it with `curl -fsS https://dl.brave.com/install.sh | sh`';

/** What people name in the binary's place: a shortcut on Windows, the app folder on macOS. */
function getBrowserPathHint(browserPath: string, platform: NodeJS.Platform): string {
  if (platform === 'win32' && !/\.exe$/i.test(browserPath)) {
    return ' Name the .exe itself, not a shortcut to it.';
  }
  if (platform === 'darwin' && browserPath.endsWith('.app')) {
    const app = path.posix.basename(browserPath, '.app');
    return ` Name the binary inside the app: ${path.posix.join(browserPath, 'Contents', 'MacOS', app)}.`;
  }
  return '';
}

/** What a launch with no browser to run says: how to get Brave, or what is wrong with BROWSER_PATH. */
export function getNoBrowserMessage(
  browserPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const attach = '\n  Or point CHROME_CDP_URL at a browser you started yourself.';
  if (!browserPath) {
    const install = getBraveInstallHint(platform);
    return `Brave not found. ${install}, or set BROWSER_PATH to another Chromium browser.${attach}`;
  }
  const hint = getBrowserPathHint(browserPath, platform);
  return `BROWSER_PATH is ${browserPath}, which is not an executable file.${hint}${attach}`;
}
