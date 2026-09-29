import { describe, it, expect, vi, afterEach } from 'vitest';
import type CDP from 'chrome-remote-interface';
import { config } from '@jobbot/core/config';
import {
  revealChallengeTab,
  raiseBrowserWindow,
  handleBotChallenge,
} from '#src/anti-bot/challenge.js';
import { solveCaptcha } from '#src/sidecar.js';
import { isBotPage } from '#src/anti-bot/bot-bypass.js';

vi.mock('#src/sidecar.js', () => ({ solveCaptcha: vi.fn() }));
vi.mock('#src/anti-bot/bot-bypass.js', () => ({
  isBotPage: vi.fn(),
  pageTextForBotCheck: vi.fn().mockResolvedValue('just a moment...'),
  evaluateIsolated: vi.fn().mockResolvedValue({ url: 'https://example.com/' }),
}));
vi.mock('@jobbot/core/notifier', () => ({ notifyDesktop: vi.fn() }));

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
    vi.mocked(isBotPage).mockReset();
  });

  it('clears the page with the solver and never wakes the user', async () => {
    config.botBypass.mode = 'auto';
    config.botBypass.settleTimeoutMs = 1000;
    // Blocked when the dispatcher looks, clear once the widget was clicked.
    vi.mocked(isBotPage).mockReturnValueOnce(true).mockReturnValue(false);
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
    vi.mocked(isBotPage).mockReturnValue(true);
    vi.mocked(solveCaptcha).mockResolvedValue(false);
    const { client, bringToFront } = fakeClient();

    await expect(handleBotChallenge(client, { profile: 'search', targetId: 'T2' })).resolves.toBe(
      false,
    );

    expect(solveCaptcha).toHaveBeenCalledOnce();
    // The manual path fronts the tab; reaching it is the whole point of the test.
    expect(bringToFront).toHaveBeenCalledOnce();
  });

  it('does not reach the solver in manual mode', async () => {
    config.botBypass.mode = 'manual';
    config.botBypass.manualTimeoutMs = 0;
    vi.mocked(isBotPage).mockReturnValue(true);
    const { client } = fakeClient();

    await handleBotChallenge(client, { profile: 'main', targetId: 'T3' });

    expect(solveCaptcha).not.toHaveBeenCalled();
  });
});
