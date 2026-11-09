import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { rebuildConfig } from '@postingwatch/core/config';
import { checkApi } from '#src/client.js';

/** What the fake API answers to its health check. */
let health: unknown;
let server: http.Server;

beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(health));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  vi.stubEnv('POSTINGWATCH_API_URL', `http://127.0.0.1:${port}`);
  rebuildConfig();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  rebuildConfig();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('checkApi', () => {
  // Every other route answers 503 until the store is ready, so a fetched posting would be lost.
  it('refuses an API that is still starting', async () => {
    health = { ok: true, starting: true };
    await expect(checkApi()).rejects.toThrow();
  });

  it('passes an API that has finished starting', async () => {
    health = { ok: true, starting: false };
    await expect(checkApi()).resolves.toBeUndefined();
  });
});
