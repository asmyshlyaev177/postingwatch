import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { connect, openedOf } from './socket-client.js';

// The log itself is fetch-run's. What the socket code owns is ending a reader's subscription
// with its socket: left behind, every frame of every later run is sent to a dead reader.
const subscriptions = vi.hoisted(() => ({ opened: 0, ended: 0 }));
vi.mock('#src/fetch-run.js', () => ({
  subscribeFetchRun: () => {
    subscriptions.opened += 1;
    return () => (subscriptions.ended += 1);
  },
}));
vi.mock('@postingwatch/core/debug', () => ({ log: vi.fn() }));

import { createLiveUpdates } from '#src/live.js';

let server: Server;
let base: string;

beforeAll(async () => {
  server = createLiveUpdates((_req, res) => res.end()).createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

describe('a run-log reader', () => {
  it('ends its subscription when its socket closes, cleanly or cut off', async () => {
    const url = `${base.replace(/^http/, 'ws')}/api/fetch/log?since=0`;
    const clean = openedOf(await connect(url, base));
    const cut = openedOf(await connect(url, base));
    expect(subscriptions.opened).toBe(2);

    clean.close();
    cut.terminate();
    await vi.waitFor(() => expect(subscriptions.ended).toBe(2));
  });
});
