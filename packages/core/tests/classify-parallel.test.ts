import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// Neither live file is read and a shell CLASSIFY_WORKERS is dropped, so the worker
// runs the code's default against the stand-in provider below.
vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/jobbot-classify-parallel-${process.pid}`;
  process.env.ENV_FILE = `${dir}/none.env`;
  process.env.SETTINGS_FILE = `${dir}/none.jsonc`;
  delete process.env.CLASSIFY_WORKERS;
});
vi.mock('#src/debug.js', () => ({
  log: vi.fn(),
  withSite: (_site: string, fn: () => unknown) => fn(),
}));
vi.mock('#src/notifier.js', () => ({
  notifyDesktop: vi.fn(),
  sendEntryTelegram: vi.fn(async () => undefined),
}));

const { rebuildConfig } = await import('#src/config.js');
const { closeDb, openDb } = await import('#src/db.js');
const { filterLinks, submitJob } = await import('#src/jobs.js');
const { queueCounts, startWorker } = await import('#src/queue.js');

// Varied prose: franc reads one sentence repeated twenty times as German.
const BODY = [
  'We are hiring a senior React developer to join our product team. The role is fully remote.',
  'You will build the dashboards our customers use every day, with React and TypeScript on the',
  'frontend and a small Node service behind them. You will work closely with two designers and',
  'three backend engineers, review their pull requests, and help us decide what to build next.',
  'What we expect: five or more years of experience with modern frontend tooling, a habit of',
  'writing tests before shipping, and clear written communication, since most of our team works',
  'across several time zones and the decisions we make are written down rather than said aloud.',
  'What we offer: a flexible schedule, a yearly budget for books and courses, new hardware every',
  'three years, and a team that reviews code with care and answers questions without judgement.',
  'The hiring process has three steps: a call with the hiring manager, a take-home exercise that',
  'takes about two hours, and a final conversation with the people you would work with each day.',
].join('\n');

/** OpenRouter as the classifier sees it: a model list, and chat calls held open until released. */
function createProvider() {
  const held: ServerResponse[] = [];
  let isReleased = false;
  const answer = (res: ServerResponse) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '{"isJob": true}' } }] }));
  };
  const server = createServer((req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [] }));
      return;
    }
    req.resume();
    req.on('end', () => {
      if (isReleased) answer(res);
      else held.push(res);
    });
  });
  const release = () => {
    isReleased = true;
    for (const res of held.splice(0)) answer(res);
  };
  return { server, held, release };
}

const provider = createProvider();

beforeAll(async () => {
  await new Promise<void>((resolve) => provider.server.listen(0, '127.0.0.1', resolve));
  const { port } = provider.server.address() as AddressInfo;
  // The paid route, one merged call per posting, as production runs it. A gate prompt
  // puts the model in use, so the worker resolves that route before its first posting.
  vi.stubEnv('OPENROUTER_URL', `http://127.0.0.1:${port}/api`);
  vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test');
  vi.stubEnv('OPENROUTER_PAID_MODEL', 'test/paid-model');
  vi.stubEnv('MERGED_PROMPT', 'Report every fact as JSON.');
  vi.stubEnv('JOB_PROMPT', 'Is this a job? Reply {"isJob": true/false}');
  rebuildConfig();
});

afterAll(() => {
  provider.server.closeAllConnections();
  provider.server.close();
  vi.unstubAllEnvs();
});

beforeEach(() => {
  openDb(':memory:');
});

afterEach(() => {
  closeDb();
});

/** Queue a posting the way the API does. */
function queuePosting(url: string): number {
  filterLinks([url]);
  const submitted = submitJob({
    url,
    site: 'example',
    title: 'Senior React Developer',
    text: BODY,
  });
  if (submitted.status !== 'queued') throw new Error(`${url} was not queued`);
  return submitted.id;
}

it('asks the model about five postings at once', async () => {
  const ids = Array.from({ length: 8 }, (_, n) => queuePosting(`https://example.com/jobs/${n}`));
  const statuses = new Map<number, string | undefined>();
  const worker = startWorker({
    onSettled: (job, outcome) => statuses.set(job.id, outcome?.status),
  });

  // Nothing answers until five calls are open together, which calls made in turn never reach.
  await vi.waitFor(() => expect(provider.held).toHaveLength(5), { timeout: 2_000 });
  // A loop keeps its posting claimed until the model answers, so a sixth loop would show here.
  expect(queueCounts()).toEqual({ pending: 3, processing: 5 });

  provider.release();
  await vi.waitFor(() => expect(statuses.size).toBe(ids.length), { timeout: 2_000 });
  await worker.stop();
  expect(ids.map((id) => statuses.get(id))).toEqual(ids.map(() => 'passed'));
});
