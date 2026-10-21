import { describe, it, expect, vi, afterEach } from 'vitest';
import type CDP from 'chrome-remote-interface';
import { config } from '@postingwatch/core/config';
import {
  revealChallengeTab,
  raiseBrowserWindow,
  handleBotChallenge,
} from '#src/anti-bot/challenge.js';
import { solveCaptcha } from '#src/sidecar.js';
import { readBotWall, type BotWall } from '#src/anti-bot/bot-bypass.js';
import { notifyDesktop } from '@postingwatch/core/notifier';

vi.mock('#src/sidecar.js', () => ({ solveCaptcha: vi.fn() }));
const container = vi.hoisted(() => ({ isOn: false, raise: vi.fn(() => Promise.resolve()) }));
vi.mock('#src/browser-container.js', () => ({
  isContainerMode: () => container.isOn,
  raiseContainerWindow: container.raise,
  getBrowserViewUrl: () => 'http://127.0.0.1:1357/?usr=postingwatch&pwd=postingwatch',
}));
vi.mock('#src/anti-bot/bot-bypass.js', () => ({
  readBotWall: vi.fn(),
  detectBotWall: vi.fn().mockReturnValue(null),
  readPageSignals: vi.fn().mockResolvedValue({
    text: 'the posting',
    title: '',
    url: 'https://example.com/',
    status: 200,
  }),
}));

const CHALLENGE: BotWall = { kind: 'challenge', evidence: '"just a moment" + HTTP 403' };
const BLOCK: BotWall = { kind: 'block', evidence: '"you have been blocked" + HTTP 403' };
vi.mock('@postingwatch/core/notifier', () => ({ notifyDesktop: vi.fn() }));

const spawn = vi.fn(() => ({ on: vi.fn() }));
// promisify() has no custom hook on a mock, so it resolves the first callback
// value — which is what the module destructures `stdout` out of.
const execFile = vi.fn((cmd: string, _args: string[], cb: (e: null, r: unknown) => void) =>
  cb(null, { stdout: cmd === 'pgrep' ? '4242\n4310\n' : '' }),
);
vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => spawn(...(args as [])),
  execFile: (...args: unknown[]) => execFile(...(args as [string, string[], () => void])),
}));

function fakeClient(bringToFront = vi.fn().mockResolvedValue(undefined)) {
  return { client: { Page: { bringToFront } } as unknown as CDP.Client, bringToFront };
}

describe('revealChallengeTab', () => {
  const original = config.botBypass.mode;
  afterEach(() => {
    config.botBypass.mode = original;
  });

  it('fronts the tab in manual mode, where a human is waiting to solve it', async () => {
    config.botBypass.mode = 'manual';
    const { client, bringToFront } = fakeClient();

    await revealChallengeTab(client);

    expect(bringToFront).toHaveBeenCalledOnce();
  });

  it('leaves the foreground alone in off mode', async () => {
    // Page.bringToFront activates the browser window, which takes keyboard
    // focus from whatever the user is doing. Nobody is waiting to solve the
    // challenge in off mode, so the scrape must not interrupt them.
    config.botBypass.mode = 'off';
    const { client, bringToFront } = fakeClient();

    await revealChallengeTab(client);

    expect(bringToFront).not.toHaveBeenCalled();
  });

  it('swallows a CDP failure — a dead tab must not fail the fetch', async () => {
    config.botBypass.mode = 'manual';
    const { client } = fakeClient(vi.fn().mockRejectedValue(new Error('Target closed')));

    await expect(revealChallengeTab(client)).resolves.toBeUndefined();
  });
});

describe('raiseBrowserWindow', () => {
  const originalSignature = process.env.HYPRLAND_INSTANCE_SIGNATURE;
  afterEach(() => {
    if (originalSignature === undefined) delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
    else process.env.HYPRLAND_INSTANCE_SIGNATURE = originalSignature;
    spawn.mockClear();
    execFile.mockClear();
  });

  it('asks Hyprland to focus the browser by pid — Wayland ignores bringToFront', async () => {
    process.env.HYPRLAND_INSTANCE_SIGNATURE = 'test';

    await raiseBrowserWindow(9223, 'linux');

    expect(execFile).toHaveBeenNthCalledWith(
      1,
      'pgrep',
      ['-f', '--', '--remote-debugging-port=9223'],
      expect.any(Function),
    );
    // Lowest pid of the match: the main process, the one that owns the window.
    expect(execFile).toHaveBeenNthCalledWith(
      2,
      'hyprctl',
      ['dispatch', 'hl.dsp.focus({ window = "pid:4242" })'],
      expect.any(Function),
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('falls back to wmctrl off Hyprland', async () => {
    delete process.env.HYPRLAND_INSTANCE_SIGNATURE;

    await raiseBrowserWindow(9223, 'linux');

    expect(spawn).toHaveBeenCalledWith('wmctrl', ['-a', 'Chrome'], { stdio: 'ignore' });
    expect(execFile).not.toHaveBeenCalled();
  });

  // The browser's window is on the container's X screen, which no host tool can see.
  it('raises it inside the browser container, running no host tool', async () => {
    process.env.HYPRLAND_INSTANCE_SIGNATURE = 'test';
    container.isOn = true;
    try {
      await raiseBrowserWindow(9223, 'linux');
    } finally {
      container.isOn = false;
    }

    expect(container.raise).toHaveBeenCalledWith(9223);
    expect(spawn).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  it('runs no Linux tool on Windows or macOS', async () => {
    delete process.env.HYPRLAND_INSTANCE_SIGNATURE;

    await raiseBrowserWindow(9223, 'win32');
    await raiseBrowserWindow(9223, 'darwin');

    expect(spawn).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe('handleBotChallenge in auto mode', () => {
  const original = { ...config.botBypass };
  afterEach(() => {
    Object.assign(config.botBypass, original);
    vi.mocked(solveCaptcha).mockReset();
    vi.mocked(readBotWall).mockReset();
  });

  it('clears the page with the solver and never wakes the user', async () => {
    config.botBypass.mode = 'auto';
    config.botBypass.settleTimeoutMs = 1000;
    // Walled when the dispatcher looks, clear once the widget was clicked.
    vi.mocked(readBotWall).mockResolvedValueOnce(CHALLENGE).mockResolvedValue(null);
    vi.mocked(solveCaptcha).mockResolvedValue(true);
    const { client, bringToFront } = fakeClient();

    await expect(handleBotChallenge(client, { profile: 'main', targetId: 'T1' })).resolves.toBe(
      true,
    );

    expect(solveCaptcha).toHaveBeenCalledWith('main', 'T1');
    expect(bringToFront).not.toHaveBeenCalled();
  });

  it('falls back to the manual wait when the solver recognises nothing', async () => {
    config.botBypass.mode = 'auto';
    // 0 makes the manual poll return at once; this pins the fallback, not the wait.
    config.botBypass.manualTimeoutMs = 0;
    vi.mocked(readBotWall).mockResolvedValue(CHALLENGE);
    vi.mocked(solveCaptcha).mockResolvedValue(false);
    const { client, bringToFront } = fakeClient();

    await expect(handleBotChallenge(client, { profile: 'search', targetId: 'T2' })).resolves.toBe(
      false,
    );

    expect(solveCaptcha).toHaveBeenCalledOnce();
    // The manual path fronts the tab; reaching it is the whole point of the test.
    expect(bringToFront).toHaveBeenCalledOnce();
  });

  it('names the browser tab to solve it in when the browsers run in the container', async () => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 0;
    vi.mocked(readBotWall).mockResolvedValue(CHALLENGE);
    const skip = process.env.SKIP_DESKTOP_NOTIFICATIONS;
    delete process.env.SKIP_DESKTOP_NOTIFICATIONS;
    container.isOn = true;
    try {
      await handleBotChallenge(fakeClient().client, { profile: 'main', targetId: 'T4' });
    } finally {
      container.isOn = false;
      if (skip !== undefined) process.env.SKIP_DESKTOP_NOTIFICATIONS = skip;
    }

    expect(vi.mocked(notifyDesktop).mock.calls.at(-1)?.[1]).toBe(
      'Solve the bot challenge in the browser tab at ' +
        'http://127.0.0.1:1357/?usr=postingwatch&pwd=postingwatch within 0s',
    );
  });

  it('does not reach the solver in manual mode', async () => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 0;
    vi.mocked(readBotWall).mockResolvedValue(CHALLENGE);
    const { client } = fakeClient();

    await handleBotChallenge(client, { profile: 'main', targetId: 'T3' });

    expect(solveCaptcha).not.toHaveBeenCalled();
  });
});

describe('handleBotChallenge on a block', () => {
  const original = { ...config.botBypass };
  afterEach(() => {
    Object.assign(config.botBypass, original);
    vi.mocked(solveCaptcha).mockReset();
    vi.mocked(readBotWall).mockReset();
  });

  it.each(['auto', 'manual'] as const)(
    'gives up at once in %s mode: no solver, no front, no wait',
    async (mode) => {
      // A minute would outlast the test's own timeout if the block were waited on.
      config.botBypass.mode = mode;
      config.botBypass.manualTimeoutMs = 60_000;
      vi.mocked(readBotWall).mockResolvedValue(BLOCK);
      const { client, bringToFront } = fakeClient();

      await expect(handleBotChallenge(client, { profile: 'main', targetId: 'T4' })).resolves.toBe(
        false,
      );

      expect(solveCaptcha).not.toHaveBeenCalled();
      expect(bringToFront).not.toHaveBeenCalled();
    },
  );

  it('stops waiting on a challenge that turns into a block', async () => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 60_000;
    vi.mocked(readBotWall).mockResolvedValueOnce(CHALLENGE).mockResolvedValue(BLOCK);
    const { client } = fakeClient();

    await expect(handleBotChallenge(client, { profile: 'main', targetId: 'T5' })).resolves.toBe(
      false,
    );
  });
});
