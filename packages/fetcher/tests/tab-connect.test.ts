import { describe, it, expect, vi, beforeEach } from 'vitest';

const cdp = vi.hoisted(() => ({ protocol: vi.fn(), connect: vi.fn(), version: vi.fn() }));
vi.mock('chrome-remote-interface', () => {
  const CDP = (options: unknown) => cdp.connect(options);
  CDP.Protocol = (options: unknown) => cdp.protocol(options);
  CDP.Version = (options: unknown) => cdp.version(options);
  return { default: CDP };
});

const DESCRIPTOR = { domains: [{ domain: 'Page' }] };
const optionsOf = (call: unknown[]) => call[0] as { protocol?: unknown; target?: string };

// A fresh module per test: the description it holds is per process.
const load = async () => {
  vi.resetModules();
  return import('#src/tab.js');
};

beforeEach(() => {
  cdp.protocol.mockReset();
  cdp.connect.mockReset().mockResolvedValue({ close: vi.fn() });
  cdp.version.mockReset().mockResolvedValue({
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/B1',
  });
});

describe('connectCdp', () => {
  it('fetches the protocol description once and hands it to every connection', async () => {
    cdp.protocol.mockResolvedValue(DESCRIPTOR);
    const { connectCdp } = await load();
    await connectCdp({ host: '127.0.0.1', port: 9222 });
    await connectCdp({ host: '127.0.0.1', port: 9222, target: 'T1' });
    await connectCdp({ host: '127.0.0.1', port: 9333 });
    expect(cdp.protocol).toHaveBeenCalledTimes(1);
    expect(cdp.connect.mock.calls.map((call) => optionsOf(call).protocol)).toEqual([
      DESCRIPTOR,
      DESCRIPTOR,
      DESCRIPTOR,
    ]);
  });

  // Left to itself the library connects to the first tab listed, and a tab closing meanwhile answers 500.
  it('connects to the browser itself where no tab is named', async () => {
    cdp.protocol.mockResolvedValue(DESCRIPTOR);
    const { connectCdp } = await load();
    await connectCdp({ host: '127.0.0.1', port: 9222 });
    await connectCdp({ host: '127.0.0.1', port: 9222, target: 'T1' });
    expect(cdp.connect.mock.calls.map((call) => optionsOf(call).target)).toEqual([
      '/devtools/browser/B1',
      'T1',
    ]);
  });

  it('fetches it again after a failed fetch, rather than keeping the failure', async () => {
    cdp.protocol.mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue(DESCRIPTOR);
    const { connectCdp } = await load();
    await expect(connectCdp({ host: '127.0.0.1', port: 9222 })).rejects.toThrow('ECONNREFUSED');
    await connectCdp({ host: '127.0.0.1', port: 9222 });
    expect(cdp.protocol).toHaveBeenCalledTimes(2);
    expect(optionsOf(cdp.connect.mock.calls[0]).protocol).toBe(DESCRIPTOR);
  });
});
