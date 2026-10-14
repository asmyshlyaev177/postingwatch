import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Server } from 'node:http';

vi.hoisted(() => {
  process.env.SETTINGS_FILE = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-ghost-${process.pid}.jsonc`;
});

vi.mock('@postingwatch/core/debug', () => ({
  log: vi.fn(),
  logEvent: vi.fn(),
  withSite: (_s: string, fn: () => unknown) => fn(),
  newRunId: () => 'run',
}));
vi.mock('@postingwatch/core/health/site-health', () => ({ degradedSites: () => [] }));
// The model answers nothing real: the check spends credit.
const askModel = vi.hoisted(() => vi.fn());
vi.mock('@postingwatch/core/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@postingwatch/core/llm')>()),
  askModel: (...args: unknown[]) => askModel(...args) as Promise<string>,
}));

import { closeDb, openDb } from '@postingwatch/core/db';
import { submitJob } from '@postingwatch/core/jobs';
import { createApp } from '#src/server.js';
import type { App } from '#src/server.js';

let app: App;
let server: Server;
let base: string;
const onRechecked = vi.fn();

const call = async (
  method: string,
  path: string,
  body?: unknown,
  contentType = 'application/json',
) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': contentType },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
};

const BODY = 'We are hiring a frontend engineer to build our checkout and design system. '.repeat(
  12,
);
let jobId: number;

beforeAll(async () => {
  openDb(':memory:');
  app = createApp({ onRechecked });
  await new Promise<void>((resolve) => {
    server = app.createServer().listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as { port: number };
  base = `http://127.0.0.1:${port}`;
  const result = submitJob({
    url: 'https://acme.example/jobs/1',
    site: 'acme.example',
    title: 'Frontend Engineer',
    company: 'Acme',
    text: BODY,
    description: BODY,
  });
  if (result.status !== 'queued') throw new Error('expected queued');
  jobId = result.id;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
});

beforeEach(() => {
  askModel.mockReset();
  onRechecked.mockClear();
});

describe('the model ghost check', () => {
  it("stores the model's answer on the job, tells the dashboards, and answers the verdict", async () => {
    askModel.mockResolvedValue('{"ghost": true, "reason": "Hires for an unnamed client."}');

    const { status, json } = await call('POST', `/api/jobs/${jobId}/ghost-check`, {});

    expect(status).toBe(200);
    expect(json).toEqual({
      verdict: 'ghost',
      signals: [{ id: 'model', detail: 'Hires for an unnamed client.', says: 'ghost' }],
    });
    expect(onRechecked).toHaveBeenCalledWith(jobId);
    const detail = await call('GET', `/api/jobs/${jobId}`);
    expect(detail.json.ghost).toEqual(json);
  });

  it('answers 502 with what the model said, and 404 for no such job', async () => {
    askModel.mockRejectedValue(new Error('openrouter 429: slow down'));
    const failed = await call('POST', `/api/jobs/${jobId}/ghost-check`, {});
    expect(failed).toEqual({ status: 502, json: { error: 'openrouter 429: slow down' } });

    askModel.mockResolvedValue('{"ghost": false, "reason": "x"}');
    expect((await call('POST', '/api/jobs/999999/ghost-check', {})).status).toBe(404);
  });

  it('takes JSON only, like every route that spends money', async () => {
    expect((await call('POST', `/api/jobs/${jobId}/ghost-check`, {}, 'text/plain')).status).toBe(
      415,
    );
    expect(askModel).not.toHaveBeenCalled();
  });
});
