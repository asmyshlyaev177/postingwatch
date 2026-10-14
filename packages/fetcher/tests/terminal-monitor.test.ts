import { describe, it, expect } from 'vitest';
import {
  findScreenLayout,
  getAncestors,
  getScreenWorkAreas,
  getTerminalAppTty,
  parseScreenLayout,
  pickTerminalWorkArea,
  type WindowList,
} from '#src/terminal-monitor.js';

const line = (value: unknown): string => `${JSON.stringify(value)}\r\n`;

describe('parseScreenLayout', () => {
  const primary = { device: '\\\\.\\DISPLAY1', x: 0, y: 0, width: 1920, height: 1040 };
  const second = { device: '\\\\.\\DISPLAY2', x: 1920, y: 0, width: 1280, height: 752 };

  it("reads every monitor's work area and that of the one showing the console", () => {
    const layout = { terminal: second, screens: [primary, second] };
    expect(parseScreenLayout(line(layout))).toEqual(layout);
  });

  it('keeps a monitor left of or above the primary one, where coordinates are negative', () => {
    const left = { device: '\\\\.\\DISPLAY3', x: -1920, y: -200, width: 1920, height: 1040 };
    const layout = { terminal: left, screens: [primary, left] };
    expect(parseScreenLayout(line(layout))).toEqual(layout);
  });

  it('keeps the monitors when no window shows the console', () => {
    const layout = { terminal: null, screens: [primary] };
    expect(parseScreenLayout(line(layout))).toEqual(layout);
  });

  it('is null for anything that is not a layout of whole, non-empty rectangles', () => {
    const outputs = [
      '',
      'Add-Type : Cannot add type.',
      line(null),
      line({ terminal: primary }),
      line({ terminal: null, screens: [{ device: 'd', x: 0, y: 0 }] }),
      line({ terminal: { ...primary, width: 0 }, screens: [] }),
      line({ terminal: null, screens: [{ ...primary, x: '0' }] }),
      line({ terminal: null, screens: [{ ...primary, x: 0.5 }] }),
    ];
    for (const output of outputs) expect(parseScreenLayout(output)).toBeNull();
  });
});

// `ps -A -o pid=,ppid=,tty=,comm=` on the macOS VM, trimmed to the run's ancestors:
// Terminal > login > zsh > pnpm start > pnpm > tsx > the API > the fetcher, which has no tty.
const PS = `    1     0 ??       /sbin/launchd
 1406     1 ??       /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal
 3129  3049 ??       /Users/alex/.nvm/versions/node/v24.21.0/bin/node
 2671  1406 ttys000  login
 2673  2671 ttys000  -zsh
 3031  2673 ttys000  pnpm
 3033  3031 ttys000  /Users/alex/Library/pnpm/package-manager-store/v11/links/@/pnpm/12.4.1/bin/../node_modules/pnpm/pnpm
 3041  3033 ttys000  node
 3049  3041 ttys000  /Users/alex/.nvm/versions/node/v24.21.0/bin/node
 4100     1 ??       /Applications/Visual Studio Code.app/Contents/MacOS/Electron
 4120  4100 ??       /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper
 4130  4120 ttys004  /bin/zsh
 4140  4130 ttys004  node`;

describe('getAncestors', () => {
  it('walks up from the process to the last ancestor below launchd, nearest first', () => {
    expect(getAncestors(3049, PS).map((a) => a.pid)).toEqual([
      3049, 3041, 3033, 3031, 2673, 2671, 1406,
    ]);
  });

  it("keeps each one's tty and command, a path with spaces among them", () => {
    expect(getAncestors(4140, PS)).toEqual([
      { pid: 4140, tty: 'ttys004', command: 'node' },
      { pid: 4130, tty: 'ttys004', command: '/bin/zsh' },
      {
        pid: 4120,
        tty: '??',
        command:
          '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper',
      },
      {
        pid: 4100,
        tty: '??',
        command: '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
      },
    ]);
  });

  it('is empty for a process ps does not list, such as one that has just exited', () => {
    expect(getAncestors(4242, PS)).toEqual([]);
  });

  it('ends on a loop rather than spinning, should a reused pid ever make one', () => {
    expect(getAncestors(5, '5 6 ?? a\n6 5 ?? b').map((a) => a.pid)).toEqual([5, 6]);
  });
});

describe('getTerminalAppTty', () => {
  it("names the tty of the nearest ancestor that has one, the fetcher's own being none", () => {
    expect(getTerminalAppTty(getAncestors(3129, PS))).toBe('/dev/ttys000');
  });

  // Scripting another app's windows would cost the user an Automation prompt.
  it('is null outside Terminal.app, even with Terminal.app open', () => {
    expect(getTerminalAppTty(getAncestors(4140, PS))).toBeNull();
  });
});

const PRIMARY = { x: 0, y: 0, width: 1440, height: 900 };
const appWindow = (pid: number, x: number, y: number, layer = 0) => ({
  pid,
  layer,
  alpha: 1,
  x,
  y,
  width: 800,
  height: 500,
});

/** A 1440x900 primary screen with a 1920x1080 one to its right, tops aligned. */
function listWith(
  windows: WindowList['windows'],
  terminal: WindowList['terminal'] = null,
): WindowList {
  return {
    terminal,
    screens: [
      {
        name: 'Built-in Retina Display',
        frame: PRIMARY,
        visible: { x: 0, y: 0, width: 1440, height: 875 },
      },
      {
        name: 'DELL U2723QE',
        frame: { x: 1440, y: -180, width: 1920, height: 1080 },
        visible: { x: 1440, y: -180, width: 1920, height: 1055 },
      },
    ],
    windows,
  };
}

describe('pickTerminalWorkArea', () => {
  const ancestors = [905, 880, 611, 610, 412];
  const second = { device: 'DELL U2723QE', x: 1440, y: 25, width: 1920, height: 1055 };

  it("returns the visible part of the screen showing the terminal app's window", () => {
    const list = listWith([appWindow(412, 1600, 200)]);

    expect(pickTerminalWorkArea(ancestors, list)).toEqual(second);
  });

  it('measures down from the top of the primary screen, as Chromium places windows', () => {
    // In Cocoa terms this screen's bottom edge is 900 points up, so it sits above the primary one.
    const list: WindowList = {
      screens: [
        { name: 'Primary', frame: PRIMARY, visible: { x: 0, y: 70, width: 1440, height: 805 } },
        {
          name: 'Above',
          frame: { x: 0, y: 900, width: 1440, height: 900 },
          visible: { x: 0, y: 900, width: 1440, height: 900 },
        },
      ],
      windows: [appWindow(412, 100, -700)],
      terminal: null,
    };

    expect(pickTerminalWorkArea(ancestors, list)).toEqual({
      device: 'Above',
      x: 0,
      y: -900,
      width: 1440,
      height: 900,
    });
    list.windows = [appWindow(412, 100, 100)];
    // The menu bar takes 25 points at the top, and the Dock 70 at the bottom.
    expect(pickTerminalWorkArea(ancestors, list)).toEqual({
      device: 'Primary',
      x: 0,
      y: 25,
      width: 1440,
      height: 805,
    });
  });

  it("follows the front one of the terminal app's windows, the list being front to back", () => {
    const list = listWith([
      appWindow(700, 100, 100),
      appWindow(412, 1600, 200),
      appWindow(412, 100, 100),
    ]);

    expect(pickTerminalWorkArea(ancestors, list)).toEqual(second);
  });

  it('skips the menu bar, Dock and other windows above the app layer', () => {
    const list = listWith([appWindow(412, 100, 100, 25), appWindow(412, 1600, 200)]);

    expect(pickTerminalWorkArea(ancestors, list)).toEqual(second);
  });

  it("takes Terminal.app's word for the window that runs PostingWatch over the front one", () => {
    const postingWatchWindow = { x: 1600, y: 200, width: 800, height: 500 };
    const list = listWith(
      [appWindow(412, 100, 100), appWindow(412, 1600, 200)],
      postingWatchWindow,
    );

    expect(pickTerminalWorkArea(ancestors, list)).toEqual(second);
  });

  it('takes the screen holding most of a window that spans two', () => {
    const list = listWith([appWindow(412, 1000, 100)]);

    expect(pickTerminalWorkArea(ancestors, list)?.device).toBe('Built-in Retina Display');
    list.windows = [appWindow(412, 1100, 100)];
    expect(pickTerminalWorkArea(ancestors, list)?.device).toBe('DELL U2723QE');
  });

  it('is null when no ancestor shows a window, as under tmux, whose server launchd owns', () => {
    expect(pickTerminalWorkArea(ancestors, listWith([appWindow(700, 100, 100)]))).toBeNull();
    expect(
      pickTerminalWorkArea(ancestors, {
        screens: [],
        windows: [appWindow(412, 0, 0)],
        terminal: null,
      }),
    ).toBeNull();
  });
});

describe('getScreenWorkAreas', () => {
  it("lists every screen's visible part, measured down from the top of the primary one", () => {
    expect(getScreenWorkAreas(listWith([]))).toEqual([
      { device: 'Built-in Retina Display', x: 0, y: 25, width: 1440, height: 875 },
      { device: 'DELL U2723QE', x: 1440, y: 25, width: 1920, height: 1055 },
    ]);
  });
});

describe('findScreenLayout', () => {
  it('asks nothing on Linux', async () => {
    expect(await findScreenLayout(process.pid, 'linux')).toBeNull();
  });

  // Terminal.app sets TERM_PROGRAM; an ssh session has none and no screen to look at.
  it.runIf(process.platform === 'darwin' && process.env.TERM_PROGRAM === 'Apple_Terminal')(
    'finds the screen of the Terminal window these tests run in, among all of them',
    async () => {
      const layout = await findScreenLayout(process.pid);

      expect(layout?.screens).toContainEqual(layout?.terminal);
    },
    15_000,
  );
});
