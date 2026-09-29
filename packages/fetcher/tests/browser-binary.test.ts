import { describe, it, expect } from 'vitest';
import { findBrowserBinary, getNoBrowserMessage, type BrowserLookup } from '#src/browser-binary.js';

/** A machine where exactly `files` exist, so each OS's lookup runs on any OS. */
function machine(
  platform: NodeJS.Platform,
  files: string[],
  env: NodeJS.ProcessEnv = {},
  browserPath = '',
): BrowserLookup {
  const present = new Set(files);
  return { platform, env, home: '', browserPath, isExecutable: (file) => present.has(file) };
}

const WINDOWS_ENV = {
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\alex\\AppData\\Local',
  PATH: 'C:\\Windows\\system32;C:\\Windows',
};
const CHROME_AND_EDGE_ON_WINDOWS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

// One browser on every OS, and only Brave: the stealth rests on its fingerprint defences.
describe('findBrowserBinary on Windows', () => {
  it('finds Brave installed for the machine', () => {
    const brave = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    const files = [...CHROME_AND_EDGE_ON_WINDOWS, brave];
    expect(findBrowserBinary(machine('win32', files, WINDOWS_ENV))).toBe(brave);
  });

  it('finds Brave installed for the user alone, under LocalAppData', () => {
    const brave =
      'C:\\Users\\alex\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
    expect(findBrowserBinary(machine('win32', [brave], WINDOWS_ENV))).toBe(brave);
  });

  it('takes neither Chrome nor Edge, which ships with Windows', () => {
    expect(findBrowserBinary(machine('win32', CHROME_AND_EDGE_ON_WINDOWS, WINDOWS_ENV))).toBeNull();
  });

  it('searches PATH with its own separator', () => {
    const brave = 'D:\\portable\\brave.exe';
    const env = { ...WINDOWS_ENV, PATH: `${WINDOWS_ENV.PATH};D:\\portable` };
    expect(findBrowserBinary(machine('win32', [brave], env))).toBe(brave);
  });
});

describe('findBrowserBinary on macOS', () => {
  it('finds Brave in /Applications, or in the user own Applications folder', () => {
    const system = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    const user = '/Users/alex/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
    expect(findBrowserBinary(machine('darwin', [system]))).toBe(system);
    expect(findBrowserBinary({ ...machine('darwin', [user]), home: '/Users/alex' })).toBe(user);
  });

  it('takes no other browser', () => {
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    expect(findBrowserBinary(machine('darwin', [chrome]))).toBeNull();
  });
});

describe('findBrowserBinary on Linux', () => {
  it('resolves a name on PATH to an absolute path, which SeleniumBase needs', () => {
    const env = { PATH: '/usr/local/bin:/usr/bin' };
    expect(findBrowserBinary(machine('linux', ['/usr/bin/brave'], env))).toBe('/usr/bin/brave');
  });

  it('takes no other browser', () => {
    const env = { PATH: '/usr/bin' };
    const files = ['/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/opera'];
    expect(findBrowserBinary(machine('linux', files, env))).toBeNull();
  });

  // The fetcher and the sidecar run from different folders, so a relative path names two files.
  it('never takes a browser from a relative PATH entry, the empty one included', () => {
    const env = { PATH: '/usr/bin::.:bin' };
    expect(findBrowserBinary(machine('linux', ['brave', 'bin/brave'], env))).toBeNull();
  });
});

describe('BROWSER_PATH', () => {
  it('wins over the Brave the lookup would find', () => {
    const own = '/opt/chromium/chrome';
    const lookup = machine('linux', ['/usr/bin/brave-browser', own], { PATH: '/usr/bin' }, own);
    expect(findBrowserBinary(lookup)).toBe(own);
  });

  // A typo would otherwise hand the run to another browser, on another profile, without a word.
  it('finds nothing when it names no file, rather than falling back', () => {
    const lookup = machine('linux', ['/usr/bin/brave-browser'], { PATH: '/usr/bin' }, '/opt/typo');
    expect(findBrowserBinary(lookup)).toBeNull();
  });

  it('takes no shortcut on Windows, which counts one as executable', () => {
    const shortcut = 'C:\\Users\\alex\\Desktop\\Brave.lnk';
    expect(findBrowserBinary(machine('win32', [shortcut], WINDOWS_ENV, shortcut))).toBeNull();
  });
});

describe('getNoBrowserMessage', () => {
  it('says how to get Brave on the OS the launch failed on', () => {
    expect(getNoBrowserMessage('', 'win32')).toContain('https://brave.com/download/');
    expect(getNoBrowserMessage('', 'darwin')).toContain('https://brave.com/download/');
    expect(getNoBrowserMessage('', 'linux')).toContain('https://dl.brave.com/install.sh');
    expect(getNoBrowserMessage('', 'linux')).toContain('CHROME_CDP_URL');
  });

  it('names the binary inside an app folder, and the .exe behind a shortcut', () => {
    expect(getNoBrowserMessage('/Applications/Brave Browser.app', 'darwin')).toContain(
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    );
    expect(getNoBrowserMessage('C:\\Users\\alex\\Desktop\\Brave.lnk', 'win32')).toContain(
      'Name the .exe itself',
    );
  });
});
