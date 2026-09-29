import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { getLocalApiUrl, isApiAnswering } from '#src/api-address.js';

describe('getLocalApiUrl', () => {
  it('dials loopback for a wildcard bind, which is how API_HOST=0.0.0.0 opens the LAN', () => {
    expect(getLocalApiUrl('0.0.0.0', 1356)).toBe('http://127.0.0.1:1356');
    expect(getLocalApiUrl('', 1356)).toBe('http://127.0.0.1:1356');
    expect(getLocalApiUrl('::', 1356)).toBe('http://[::1]:1356');
  });

  it('dials any other host as it is, bracketing an IPv6 literal', () => {
    expect(getLocalApiUrl('127.0.0.1', 4100)).toBe('http://127.0.0.1:4100');
    expect(getLocalApiUrl('192.168.100.7', 1356)).toBe('http://192.168.100.7:1356');
    expect(getLocalApiUrl('::1', 1356)).toBe('http://[::1]:1356');
  });
});

describe('isApiAnswering', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
    servers.length = 0;
  });

  async function serve(status: number): Promise<string> {
    const server = http.createServer((req, res) => {
      res.statusCode = req.url === '/api/health' ? status : 404;
      res.end('{}');
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it('is true for an API that says it is healthy', async () => {
    expect(await isApiAnswering(await serve(200))).toBe(true);
  });

  it('is false for a server that fails the health check', async () => {
    expect(await isApiAnswering(await serve(500))).toBe(false);
  });

  it('is false where nothing listens', async () => {
    const url = await serve(200);
    await new Promise((resolve) => servers.pop()!.close(resolve));
    expect(await isApiAnswering(url)).toBe(false);
  });
});
