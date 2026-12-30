import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type CDP from 'chrome-remote-interface';
import { config } from '@postingwatch/core/config';
import { handleBotChallenge } from '#src/anti-bot/challenge.js';
import { withSoundOn } from '#src/anti-bot/sound.js';
import { readBotWall, type BotWall } from '#src/anti-bot/bot-bypass.js';

// Every setMuted(<bool>) the control page was asked for, in order, per browser port.
const calls: string[] = [];
let isExtensionLoaded = true;

vi.mock('chrome-remote-interface', () => ({
  // connectCdp fetches the protocol description once; these fake clients ignore it.
  default: Object.assign(
    vi.fn(async (opts: { port: number; target?: string }) => ({
      Target: {
        createTarget: vi.fn().mockResolvedValue({ targetId: 'CONTROL' }),
        closeTarget: vi.fn().mockResolvedValue(undefined),
      },
      Runtime: {
        evaluate: vi.fn(async ({ expression }: { expression: string }) => {
          if (expression.startsWith('typeof setMuted')) {
            return { result: { value: isExtensionLoaded ? 'ready' : 'complete' } };
          }
          calls.push(`${opts.port} ${expression}`);
          return { result: { value: undefined } };
        }),
      },
      close: vi.fn().mockResolvedValue(undefined),
    })),
    {
      Protocol: async () => ({ domains: [] }),
      Version: async () => ({ webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/browser/B1' }),
    },
  ),
}));
vi.mock('#src/sidecar.js', () => ({ solveCaptcha: vi.fn().mockResolvedValue(false) }));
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
vi.mock('@postingwatch/core/notifier', () => ({ notifyDesktop: vi.fn() }));

const CHALLENGE: BotWall = { kind: 'challenge', evidence: '"just a moment" + HTTP 403' };
const BLOCK: BotWall = { kind: 'block', evidence: '"you have been blocked" + HTTP 403' };

/** A page client of the browser at `port`, as chrome-remote-interface hands one out. */
const tabOn = (port: number) =>
  ({ host: '127.0.0.1', port, Page: { bringToFront: vi.fn() } }) as unknown as CDP.Client;

describe('withSoundOn', () => {
  beforeEach(() => {
    calls.length = 0;
    isExtensionLoaded = true;
  });

  it('unmutes for the wait and mutes after it', async () => {
    const seen = await withSoundOn(tabOn(9300), async () => [...calls]);

    expect(seen).toEqual(['9300 setMuted(false)']);
    expect(calls).toEqual(['9300 setMuted(false)', '9300 setMuted(true)']);
  });

  it('mutes again when the wait throws', async () => {
    const wait = withSoundOn(tabOn(9301), async () => {
      throw new Error('Target closed');
    });

    await expect(wait).rejects.toThrow('Target closed');
    expect(calls).toEqual(['9301 setMuted(false)', '9301 setMuted(true)']);
  });

  it('keeps the sound on until the last of two overlapping challenges in one browser ends', async () => {
    let endFirst!: () => void;
    const first = withSoundOn(tabOn(9302), () => new Promise<void>((r) => (endFirst = r)));
    await vi.waitFor(() => expect(endFirst).toBeDefined());
    await withSoundOn(tabOn(9302), async () => {});

    expect(calls).toEqual(['9302 setMuted(false)']);
    endFirst();
    await first;
    expect(calls).toEqual(['9302 setMuted(false)', '9302 setMuted(true)']);
  });

  it('runs the wait as usual in a browser without the extension', async () => {
    isExtensionLoaded = false;

    await expect(withSoundOn(tabOn(9303), async () => 'solved')).resolves.toBe('solved');
    expect(calls).toEqual([]);
  });
});

describe('handleBotChallenge', () => {
  const original = { ...config.botBypass };
  beforeEach(() => {
    calls.length = 0;
    isExtensionLoaded = true;
    config.botBypass.mode = 'manual';
    config.botBypass.settleTimeoutMs = 300;
  });
  afterEach(() => {
    Object.assign(config.botBypass, original);
    vi.mocked(readBotWall).mockReset();
  });

  const SOUND_ON_THEN_OFF = (port: number) => [`${port} setMuted(false)`, `${port} setMuted(true)`];

  it('mutes once the challenge clears', async () => {
    config.botBypass.manualTimeoutMs = 5_000;
    vi.mocked(readBotWall).mockResolvedValueOnce(CHALLENGE).mockResolvedValue(null);

    await expect(handleBotChallenge(tabOn(9310))).resolves.toBe(true);
    expect(calls).toEqual(SOUND_ON_THEN_OFF(9310));
  });

  it('mutes once the wait times out', async () => {
    config.botBypass.manualTimeoutMs = 0;
    vi.mocked(readBotWall).mockResolvedValue(CHALLENGE);

    await expect(handleBotChallenge(tabOn(9311))).resolves.toBe(false);
    expect(calls).toEqual(SOUND_ON_THEN_OFF(9311));
  });

  it('mutes once the challenge turns into a block', async () => {
    config.botBypass.manualTimeoutMs = 60_000;
    vi.mocked(readBotWall).mockResolvedValueOnce(CHALLENGE).mockResolvedValue(BLOCK);

    await expect(handleBotChallenge(tabOn(9312))).resolves.toBe(false);
    expect(calls).toEqual(SOUND_ON_THEN_OFF(9312));
  });

  it('mutes when the wait throws', async () => {
    config.botBypass.manualTimeoutMs = 60_000;
    vi.mocked(readBotWall)
      .mockResolvedValueOnce(CHALLENGE)
      .mockRejectedValue(new Error('WebSocket is not open'));

    await expect(handleBotChallenge(tabOn(9313))).rejects.toThrow('WebSocket is not open');
    expect(calls).toEqual(SOUND_ON_THEN_OFF(9313));
  });

  it('leaves the sound alone on a block met at once', async () => {
    vi.mocked(readBotWall).mockResolvedValue(BLOCK);

    await expect(handleBotChallenge(tabOn(9314))).resolves.toBe(false);
    expect(calls).toEqual([]);
  });
});
