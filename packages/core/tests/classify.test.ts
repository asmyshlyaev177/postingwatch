import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('#src/debug.js', () => {
  let n = 0;
  return {
    log: vi.fn(),
    logEvent: vi.fn(),
    withSite: (_s: string, fn: () => unknown) => fn(),
    newRunId: () => `run-${++n}`,
  };
});
vi.mock('#src/notifier.js', () => ({
  notifyDesktop: vi.fn(),
  // The worker chains .catch() on it when TELEGRAM_STREAM_ENTRIES is on in .env.
  sendEntryTelegram: vi.fn(async () => undefined),
}));
// Deterministic verdicts, no model. Every gate opens unless a test closes it.
vi.mock('#src/ollama.js', () => ({
  classifyJobPage: vi.fn(),
  classifyJobRelevance: vi.fn(),
  classifyJobEligibility: vi.fn(),
  classifyJobSalary: vi.fn(),
  classifyIsRemote: vi.fn(),
  classifyJobLanguageReq: vi.fn(),
  classifyLocationCountry: vi.fn(),
  withJobFacts: <T>(fn: () => Promise<T>) => fn(),
  // The worker's endpoint probe: nothing to resolve with the gates mocked.
  llmInUse: () => false,
  resolveLlmConn: vi.fn(),
}));

import { classifyJob } from '#src/classify.js';
import type { RemoteVerdict } from '#src/remote-scope.js';
import { config } from '#src/config.js';
import { closeDb, getDb, openDb } from '#src/db.js';
import { filterLinks, getJob, submitJob } from '#src/jobs.js';
import type { JobRow } from '#src/jobs.js';
import * as ollama from '#src/ollama.js';
import * as fmt from '#src/log-formats.js';
import {
  clearModelOutage,
  getModelOutage,
  noteModelAnswered,
  noteModelError,
} from '#src/model-health.js';
import { claimNextJob, completeJob, mergeJob, startWorker } from '#src/queue.js';
import type { WorkerOptions } from '#src/queue.js';
import { computeSimhash, findUrl } from '#src/urls.js';
import type { ClassifyOutcome, JobFacts, WorkType } from '#src/types.js';

const URL_A = 'https://example.com/jobs/12345';
const BODY =
  'React developer — senior level — remote — posted 2 days ago. ' +
  'Build customer-facing dashboards in React and TypeScript. '.repeat(20);

const snapshot = {
  keywords: config.keywords,
  minKeywords: config.minKeywords,
  stopWords: config.stopWords,
  workTypes: config.workTypes,
  excludedLocations: config.excludedLocations,
  allowedLocations: config.allowedLocations,
  blacklistedCompanies: config.blacklistedCompanies,
  locationLlmFallback: config.locationLlmFallback,
  maxAgeDays: config.maxAgeDays,
  relevanceMinChars: config.relevanceMinChars,
  allowedLanguages: config.allowedLanguages,
};

beforeEach(() => {
  openDb(':memory:');
  clearModelOutage();
  vi.clearAllMocks();
  vi.mocked(ollama.classifyJobPage).mockResolvedValue({ isJob: true });
  vi.mocked(ollama.classifyJobRelevance).mockResolvedValue({ isRelevant: true });
  vi.mocked(ollama.classifyJobEligibility).mockResolvedValue({ requiresGovEligibility: false });
  vi.mocked(ollama.classifyJobSalary).mockResolvedValue({ belowMinSalary: false });
  vi.mocked(ollama.classifyIsRemote).mockResolvedValue({
    isRemote: true,
    geoOk: true,
    kind: 'unspecified',
    locations: [],
    reason: 'test',
    modelReaches: false,
  });
  vi.mocked(ollama.classifyJobLanguageReq).mockResolvedValue(null);
  vi.mocked(ollama.classifyLocationCountry).mockResolvedValue(null);
  Object.assign(config, {
    keywords: ['react', 'typescript'],
    minKeywords: 1,
    stopWords: ['Angular'],
    workTypes: ['remote'],
    excludedLocations: [],
    allowedLocations: [],
    blacklistedCompanies: [],
    locationLlmFallback: false,
    maxAgeDays: 7,
    relevanceMinChars: 800,
    allowedLanguages: ['English'],
  });
});

afterEach(() => {
  Object.assign(config, snapshot);
  closeDb();
});

/** Queue the facts the way the API does, classify the claimed row, settle it. */
async function classify(
  extra: Partial<JobFacts> = {},
  site = 'example',
): Promise<ClassifyOutcome & { row: JobRow }> {
  const facts: JobFacts = {
    url: URL_A,
    site,
    title: 'Senior React Developer',
    company: 'Acme',
    posted: '2 days ago',
    text: BODY,
    ...extra,
  };
  filterLinks([facts.url]);
  submitJob(facts);
  const row = claimNextJob()!;
  const outcome = await classifyJob(row, JSON.parse(row.facts) as JobFacts);
  if (outcome.status === 'duplicate') mergeJob(row.id, outcome.duplicateOf);
  else completeJob(row.id, outcome);
  return { ...outcome, row };
}

const storedSimhash = (url: string) =>
  (
    getDb().prepare('SELECT simhash FROM urls WHERE url = ?').get(url) as
      | { simhash: string | null }
      | undefined
  )?.simhash ?? null;

describe('the gates, in order', () => {
  it('passes a posting every gate accepts, keeping what the notifier needs', async () => {
    const out = await classify();
    expect(out).toMatchObject({
      status: 'passed',
      title: 'Senior React Developer',
      company: 'Acme',
      posted: '2 days ago',
    });
  });

  it('drops a bot wall before anything else, naming which kind it was', async () => {
    expect((await classify({ botWall: 'challenge', text: '' })).reason).toBe('bot-challenge');
    // A block has nothing to solve; saying "challenge" would send someone to solve it.
    const blocked = { url: 'https://example.com/jobs/67890', botWall: 'block' as const };
    expect((await classify({ ...blocked, text: 'Sorry, you have been blocked' })).reason).toBe(
      'bot-block',
    );
  });

  it('drops an empty page', async () => {
    expect((await classify({ text: '' })).reason).toBe('empty-page-text');
  });

  it('drops a page with no keyword in text or title', async () => {
    const out = await classify({ text: 'Plumber wanted in Denver', title: 'Plumber' });
    expect(out).toMatchObject({ status: 'dropped', reason: 'no-keywords' });
    expect(ollama.classifyJobPage).not.toHaveBeenCalled();
  });

  it('asks for MIN_KEYWORDS distinct keywords, the title and the page counted together', async () => {
    Object.assign(config, {
      minKeywords: 2,
      keywords: ['react.js', 'react', 'frontend', 'front-end', 'typescript'],
    });
    // Two spellings of one technology are one keyword.
    const reactOnly = (
      'We are hiring an engineer to build customer-facing dashboards in React.js with a small ' +
      'remote team, and you will review React code with us every week. '
    ).repeat(15);
    expect(await classify({ text: reactOnly, title: 'Senior Engineer' })).toMatchObject({
      status: 'dropped',
      reason: 'keywords=1/2',
    });
    expect(
      await classify({
        url: 'https://example.com/jobs/2',
        text: reactOnly,
        title: 'Frontend Engineer',
      }),
    ).toMatchObject({ status: 'passed' });
  });

  it('asks for every distinct keyword when MIN_KEYWORDS is set past them', async () => {
    // Two distinct keywords, so a minimum of three would drop every posting.
    Object.assign(config, { minKeywords: 3, keywords: ['react', 'react.js', 'typescript'] });
    expect(await classify()).toMatchObject({ status: 'passed' });
    expect(
      await classify({
        url: 'https://example.com/jobs/2',
        title: 'Senior Engineer',
        text: 'A React role with no other stack named.',
      }),
    ).toMatchObject({ status: 'dropped', reason: 'keywords=1/2' });
  });

  it('applies the work-type policy to what the source parsed', async () => {
    expect((await classify({ workTypes: ['on-site'] })).status).toBe('dropped');
    expect(
      (await classify({ url: 'https://example.com/jobs/2', workTypeSkipUnknown: true })).status,
    ).toBe('dropped');
    expect(
      (await classify({ url: 'https://example.com/jobs/3', workTypes: ['remote'] })).status,
    ).toBe('passed');
  });

  it('applies the location policy to what the source parsed', async () => {
    config.excludedLocations = ['india'];
    expect((await classify({ location: 'Pune, India' })).status).toBe('dropped');
    expect((await classify({ url: 'https://example.com/jobs/2', location: 'Berlin' })).status).toBe(
      'passed',
    );
    expect((await classify({ url: 'https://example.com/jobs/3' })).status).toBe('passed');
  });

  // Wellfound "Onsite or remote", Builtin "In-Office or Remote": either arrangement may match.
  it('keeps a posting that offers any selected work type', async () => {
    expect((await classify({ workTypes: ['on-site', 'remote'] })).status).toBe('passed');
    const hybridOrOffice = await classify({
      url: 'https://example.com/jobs/2',
      workTypes: ['hybrid', 'on-site'],
    });
    expect(hybridOrOffice.reason).toBe('workTypeMismatch');
  });

  it('binds the place only when none of the selected work types it offers is remote', async () => {
    config.allowedLocations = ['tbilisi', 'georgia'];
    config.workTypes = ['remote', 'hybrid', 'on-site'];
    const inLondon = (url: string, workTypes: WorkType[]) =>
      classify({ url, location: 'London, United Kingdom', workTypes });
    expect((await inLondon('https://example.com/jobs/1', ['on-site', 'remote'])).status).toBe(
      'passed',
    );
    expect((await inLondon('https://example.com/jobs/2', ['on-site'])).reason).toBe(
      'not-allowed-location',
    );
    config.workTypes = ['hybrid', 'on-site'];
    expect((await inLondon('https://example.com/jobs/3', ['on-site', 'remote'])).reason).toBe(
      'not-allowed-location',
    );
  });

  describe('EXCLUDED_LOCATIONS', () => {
    beforeEach(() => {
      config.excludedLocations = ['india', 'ukraine', 'cameroon'];
    });

    it('drops a place certainly in an excluded country before any model call', async () => {
      expect((await classify({ location: 'Bengaluru, Karnataka, India' })).reason).toBe(
        'excluded-location',
      );
      expect(ollama.classifyJobPage).not.toHaveBeenCalled();
    });

    // The old rule read "South" as Cameroon's region, and dropped a list for one excluded country.
    it('keeps a place that only shares a word with one, and a list it is part of', async () => {
      const at = (url: string, location: string) => classify({ url, location });
      expect((await at(URL_A, 'Rotterdam, South Holland, Netherlands')).status).toBe('passed');
      expect((await at('https://example.com/jobs/2', 'Poland - Romania - Ukraine')).status).toBe(
        'passed',
      );
    });

    it('asks the model the country of an uncertain place, and of no other', async () => {
      config.locationLlmFallback = true;
      vi.mocked(ollama.classifyLocationCountry).mockResolvedValue({ countryCode: 'IN' });
      expect((await classify({ location: 'Kochi' })).reason).toBe('excluded-location');
      await classify({ url: 'https://example.com/jobs/2', location: 'Remote' });
      await classify({ url: 'https://example.com/jobs/3', location: 'Berlin, Germany' });
      expect(ollama.classifyLocationCountry).toHaveBeenCalledTimes(1);
    });
  });

  // A board's place field holds one country; companies write "remote worldwide" in the text.
  describe('a remote posting in an excluded place whose text claims no borders', () => {
    const CLAIM =
      'We are a globally distributed team, and you can work from anywhere in the world. ';
    const verdict = (over: Partial<RemoteVerdict>): RemoteVerdict => ({
      isRemote: true,
      geoOk: true,
      kind: 'worldwide',
      locations: [],
      reason: 'worldwide',
      modelReaches: true,
      ...over,
    });
    const inIndia = (extra: Partial<JobFacts> = {}) =>
      classify({
        location: 'Bengaluru, Karnataka, India',
        workTypes: ['remote'],
        description: CLAIM + BODY,
        ...extra,
      });

    beforeEach(() => {
      config.excludedLocations = ['india'];
    });

    it('leaves the place to the model, which keeps a posting it reads as worldwide', async () => {
      vi.mocked(ollama.classifyIsRemote).mockResolvedValue(verdict({}));
      expect((await inIndia()).status).toBe('passed');
      expect(ollama.classifyIsRemote).toHaveBeenCalledTimes(1);
    });

    it('drops it as excluded when the model reads it as limited to that place', async () => {
      vi.mocked(ollama.classifyIsRemote).mockResolvedValue(
        verdict({
          geoOk: false,
          kind: 'limited',
          locations: ['India'],
          reason: 'geo[India]',
          modelReaches: false,
        }),
      );
      expect((await inIndia()).reason).toBe('excluded-location');
    });

    it('drops it when only the body regex, not the model, calls it worldwide', async () => {
      vi.mocked(ollama.classifyIsRemote).mockResolvedValue(
        verdict({ locations: ['India'], reason: 'worldwide[body]', modelReaches: false }),
      );
      expect((await inIndia()).reason).toBe('excluded-location');
    });

    it('holds a posting of unknown work type too, never one attended only in person', async () => {
      config.workTypes = ['remote', 'hybrid', 'on-site'];
      vi.mocked(ollama.classifyIsRemote).mockResolvedValue(verdict({}));
      expect((await inIndia({ workTypes: undefined })).status).toBe('passed');
      const office = await inIndia({ url: 'https://example.com/jobs/2', workTypes: ['on-site'] });
      expect(office.reason).toBe('excluded-location');
      expect(ollama.classifyJobPage).toHaveBeenCalledTimes(1);
    });

    it('drops it at the screen when the text claims nothing of the kind', async () => {
      expect((await inIndia({ description: BODY })).reason).toBe('excluded-location');
      expect(ollama.classifyJobPage).not.toHaveBeenCalled();
    });
  });

  it("honours the source's own skip reason", async () => {
    const out = await classify({ skipReason: '142 applicants' });
    expect(out.status).toBe('dropped');
    expect(out.reason).toContain('142 applicants');
  });

  it('drops a blacklisted company', async () => {
    config.blacklistedCompanies = ['Acme Corp'];
    expect((await classify({ company: 'Acme  Corp Inc' })).status).toBe('dropped');
  });

  it('drops a title with a stop-word before any LLM call, whole words only', async () => {
    expect((await classify({ title: 'Senior Angular Developer' })).status).toBe('dropped');
    expect(ollama.classifyJobPage).not.toHaveBeenCalled();
    expect(
      (
        await classify({
          url: 'https://example.com/jobs/3',
          title: 'Triangular Grid React Engineer',
        })
      ).status,
    ).toBe('passed');
  });

  it('drops isJob=false', async () => {
    vi.mocked(ollama.classifyJobPage).mockResolvedValue({ isJob: false });
    expect((await classify()).reason).toBe('isJob=false');
  });

  it('drops a posting older than maxAgeDays and keeps one with no readable date', async () => {
    expect((await classify({ posted: '90 days ago' })).status).toBe('dropped');
    expect((await classify({ url: 'https://example.com/jobs/2', posted: '' })).status).toBe(
      'passed',
    );
    config.maxAgeDays = 0;
    expect(
      (await classify({ url: 'https://example.com/jobs/3', posted: '90 days ago' })).status,
    ).toBe('passed');
  });

  it('drops isRemote=false unless the source confirmed the work type', async () => {
    vi.mocked(ollama.classifyIsRemote).mockResolvedValue({
      isRemote: false,
      geoOk: true,
      kind: 'unspecified',
      locations: [],
      reason: 'onsite',
      modelReaches: false,
    });
    expect((await classify()).reason).toBe('isRemote=false');
    expect(
      (await classify({ url: 'https://example.com/jobs/2', workTypes: ['remote'] })).status,
    ).toBe('passed');
  });

  it('drops isRelevant=false, but only asks on a body long enough to judge', async () => {
    vi.mocked(ollama.classifyJobRelevance).mockResolvedValue({ isRelevant: false });
    expect((await classify()).status).toBe('dropped');
    // Unhydrated page text under the floor: kept unread.
    expect(
      (await classify({ url: 'https://example.com/jobs/2', text: 'React role, remote, apply now' }))
        .status,
    ).toBe('passed');
    // A parsed description under the floor is still the posting: asked, dropped.
    expect(
      (
        await classify({
          url: 'https://example.com/jobs/3',
          text: 'React role, remote, apply now',
          description: BODY.slice(0, 400),
        })
      ).reason,
    ).toBe('isRelevant=false');
  });

  it('drops requiresGovEligibility=true and belowMinSalary=true', async () => {
    vi.mocked(ollama.classifyJobEligibility).mockResolvedValue({ requiresGovEligibility: true });
    expect((await classify()).status).toBe('dropped');
    vi.mocked(ollama.classifyJobEligibility).mockResolvedValue({ requiresGovEligibility: false });
    vi.mocked(ollama.classifyJobSalary).mockResolvedValue({ belowMinSalary: true });
    expect((await classify({ url: 'https://example.com/jobs/2' })).reason).toBe(
      'belowMinSalary=true',
    );
  });

  it('withholds a job the employer will not hire here instead of dropping it', async () => {
    vi.mocked(ollama.classifyIsRemote).mockResolvedValue({
      isRemote: true,
      geoOk: false,
      kind: 'limited',
      locations: ['United States'],
      reason: 'geo[United States]',
      modelReaches: false,
    });
    expect(await classify()).toMatchObject({
      status: 'geo',
      reason: 'geo[United States]',
      locations: ['United States'],
    });
  });

  it('keeps a job when the remote gate answers nothing (fail-open)', async () => {
    vi.mocked(ollama.classifyIsRemote).mockResolvedValue(null);
    expect((await classify()).status).toBe('passed');
  });

  describe('a job the model gives no answer for', () => {
    /** Queue a posting the way the API does. */
    function queue(url: string, extra: Partial<JobFacts> = {}): number {
      filterLinks([url]);
      const submitted = submitJob({
        url,
        site: 'example',
        title: 'Senior React Developer',
        posted: '2 days ago',
        text: BODY,
        ...extra,
      });
      if (submitted.status !== 'queued') throw new Error(`${url} was not queued`);
      return submitted.id;
    }

    /** The real worker loop, recording what it settles and what it holds for the model. */
    function runWorker(options: Pick<WorkerOptions, 'concurrency' | 'llmRetryMs'> = {}) {
      const settled: Array<{ id: number; status: string | null }> = [];
      const held: number[][] = [];
      const checks = new Set<() => void>();
      const recheck = () => [...checks].forEach((check) => check());
      const worker = startWorker({
        concurrency: 1,
        idlePollMs: 5,
        llmRetryMs: 5,
        ...options,
        onSettled: (job, outcome) => {
          settled.push({ id: job.id, status: outcome?.status ?? null });
          recheck();
        },
        onModelDown: (_outage, ids) => {
          held.push(ids);
          recheck();
        },
      });
      /** Resolves once `ok` holds, checked after every settle and hold. */
      const until = (ok: () => boolean) =>
        new Promise<void>((resolve) => {
          const check = () => {
            if (!ok()) return;
            checks.delete(check);
            resolve();
          };
          checks.add(check);
          check();
        });
      return { settled, held, worker, until };
    }

    // The stored row, not the view: GHOST_AS_DROPPED in .env would rename the status.
    const stored = (id: number) =>
      getDb().prepare('SELECT status, reason FROM jobs WHERE id = ?').get(id) as Pick<
        JobRow,
        'status' | 'reason'
      >;

    // 2026-09-28: a merged call that timed out after 120 s dropped a real
    // LinkedIn posting as isJob=false; 18 of 54 such drops in two days were timeouts.
    it('tries it again rather than dropping it as isJob=false, saying why', async () => {
      // As the model layer does: it reports the failure, then answers null.
      vi.mocked(ollama.classifyJobPage).mockImplementationOnce(async () => {
        noteModelError('OpenRouter timed out after 120s (model z-ai/glm-5.3-flash) — no response');
        return null;
      });
      const events: Array<{ event: string; fields: Record<string, unknown> }> = [];
      fmt.setLogEvent((event, fields) => events.push({ event, fields }));
      const id = queue(URL_A);
      const run = runWorker();
      await run.until(() => run.settled.length === 1);
      await run.worker.stop();
      fmt.setLogEvent(() => {});

      expect(stored(id).status).toBe('passed');
      expect(ollama.classifyJobPage).toHaveBeenCalledTimes(2);
      // The cause travels with the retry, so the run's log can say why.
      expect(events.find((e) => e.event === 'queueNoModelAnswer')?.fields).toEqual({
        url: URL_A,
        tries: 1,
        maxTries: 3,
        waitS: 0,
        error: 'OpenRouter timed out after 120s (model z-ai/glm-5.3-flash) — no response',
      });
    });

    // A job requeued at the head of the queue went straight to another loop, and every new
    // posting's kick ended the wait: three tries could come within 100 ms of each other.
    it('waits the whole wait before the next try, whatever else wakes the queue', async () => {
      const asked: Array<{ url: string; at: number }> = [];
      vi.mocked(ollama.classifyJobPage).mockImplementation(async (url) => {
        asked.push({ url, at: Date.now() });
        if (url === URL_A && asked.length === 1) return null;
        noteModelAnswered();
        return { isJob: true };
      });
      const first = queue(URL_A);
      const run = runWorker({ concurrency: 2, llmRetryMs: 300 });
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      // A posting for the other loop, and the kicks new postings bring.
      const second = queue('https://example.com/jobs/2');
      for (let n = 0; n < 5; n++) run.worker.kick();
      await run.until(() => run.settled.length === 2);
      await run.worker.stop();

      expect(run.settled.map((s) => s.id)).toEqual([second, first]);
      const tries = asked.filter((a) => a.url === URL_A);
      expect(tries).toHaveLength(2);
      expect(tries[1].at - tries[0].at).toBeGreaterThanOrEqual(290);
    });

    it('marks the model down at the first job the provider refuses outright', async () => {
      vi.mocked(ollama.classifyJobPage).mockImplementation(async () => {
        noteModelError('OpenRouter 400: z-ai/glm-5.3-flash1 is not a valid model ID', true);
        return null;
      });
      const ids = [1, 2].map((n) => queue(`https://example.com/jobs/${n}`));
      const run = runWorker();
      await run.until(() => run.held.length === 1);
      await run.worker.stop();

      // The same answer every time: no second try, and no second job to wait for.
      expect(run.held).toEqual([[ids[0]]]);
      expect(ollama.classifyJobPage).toHaveBeenCalledTimes(1);
      expect(getModelOutage()).toMatchObject({
        jobs: 1,
        lastError: 'OpenRouter 400: z-ai/glm-5.3-flash1 is not a valid model ID',
      });
    });

    // Refusals from jobs other loops were already asking about re-declared the outage, and a
    // new `since` opened the dashboard's alert again after it was closed.
    it('marks the model down once, whatever the other loops were asking at the time', async () => {
      vi.mocked(ollama.classifyJobPage).mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        noteModelError('OpenRouter 401: No auth credentials found', true);
        return null;
      });
      const ids = [1, 2, 3].map((n) => queue(`https://example.com/jobs/${n}`));
      const run = runWorker({ concurrency: 3 });
      await run.until(() => run.held.length === 1);
      await vi.waitFor(() =>
        expect(ids.map((id) => stored(id).status)).toEqual(ids.map(() => 'pending')),
      );
      await run.worker.stop();

      expect(ollama.classifyJobPage).toHaveBeenCalledTimes(3);
      expect(run.held).toEqual([[ids[0]]]);
      expect(getModelOutage()).toMatchObject({ jobs: 1 });
    });

    it('marks one it never answers failed after three tries, saying why', async () => {
      vi.mocked(ollama.classifyJobPage).mockResolvedValue(null);
      const id = queue(URL_A);
      const run = runWorker();
      await run.until(() => run.settled.length === 1);
      await run.worker.stop();
      expect(stored(id)).toEqual({ status: 'failed', reason: 'no answer from the model' });
      expect(run.settled).toEqual([{ id, status: null }]);
      expect(run.held).toEqual([]);
      expect(ollama.classifyJobPage).toHaveBeenCalledTimes(3);
    });

    it('holds the queue after two jobs in a row, until a fetch run clears it', async () => {
      vi.mocked(ollama.classifyJobPage).mockResolvedValue(null);
      const ids = [1, 2, 3].map((n) => queue(`https://example.com/jobs/${n}`));
      const run = runWorker();
      await run.until(() => run.held.length === 1);

      expect(run.held).toEqual([ids.slice(0, 2)]);
      expect(getModelOutage()).toMatchObject({ jobs: 2 });
      // Queued again rather than failed: the model was down, not the postings.
      expect(ids.map(stored)).toEqual(ids.map(() => ({ status: 'pending', reason: null })));
      // Held: the third job never reaches the model.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ollama.classifyJobPage).toHaveBeenCalledTimes(6);

      vi.mocked(ollama.classifyJobPage).mockResolvedValue({ isJob: true });
      clearModelOutage();
      run.worker.kick();
      await run.until(() => ids.every((id) => stored(id).status === 'passed'));
      await run.worker.stop();
    });

    it('starts the count again after a job the model answers', async () => {
      // As the model layer does: a usable answer ends the streak.
      vi.mocked(ollama.classifyJobPage).mockImplementation(async (url) => {
        if (url.includes('/down-')) return null;
        noteModelAnswered();
        return { isJob: true };
      });
      const slugs = ['down-1', 'up-1', 'down-2', 'up-2', 'down-3'];
      const ids = slugs.map((slug) => queue(`https://example.com/jobs/${slug}`));
      const run = runWorker();
      await run.until(() => run.settled.length === ids.length);
      await run.worker.stop();
      expect(run.held).toEqual([]);
      expect(ids.map((id) => stored(id).status)).toEqual([
        'failed',
        'passed',
        'failed',
        'passed',
        'failed',
      ]);
    });

    it('keeps the count across a job dropped before the model is asked', async () => {
      vi.mocked(ollama.classifyJobPage).mockResolvedValue(null);
      const ids = [
        queue('https://example.com/jobs/1'),
        queue('https://example.com/jobs/2', { title: 'Senior Angular Developer' }),
        queue('https://example.com/jobs/3'),
      ];
      const run = runWorker();
      await run.until(() => run.held.length === 1);
      await run.worker.stop();
      expect(stored(ids[1])).toEqual({ status: 'dropped', reason: 'stop-word=Angular' });
      expect(run.held).toEqual([[ids[0], ids[2]]]);
    });
  });

  it('passes a vouched-for entry without looking at it', async () => {
    const out = await classify({ text: '', title: 'WTTJ listing', skipClassification: true });
    expect(out).toMatchObject({ status: 'passed', title: 'WTTJ listing' });
    expect(ollama.classifyJobPage).not.toHaveBeenCalled();
  });
});

describe('simhash storage is gated on parsed prose', () => {
  const description =
    'Build and launch the Merchant Portal MVP, leveraging the existing design system. '.repeat(20);

  it('stores the fingerprint of a fully parsed posting, network idle or not', async () => {
    await classify({ description, networkIdleTimedOut: true });
    expect(storedSimhash(URL_A)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('refuses to store a fingerprint taken from raw page text', async () => {
    await classify();
    expect(storedSimhash(URL_A)).toBeNull();
  });

  it('merges a repost whose description fingerprints the same into the job on record', async () => {
    const first = await classify({ description });
    const dup = await classify(
      { url: 'https://other.test/jobs/9', description: description + ' Apply now.' },
      'other',
    );
    expect(dup).toMatchObject({ status: 'duplicate', duplicateOf: first.row.id });
    expect(getJob(dup.row.id)).toBeNull();
    expect(getJob(first.row.id)?.urls.sort()).toEqual([URL_A, 'https://other.test/jobs/9']);
    expect(storedSimhash('https://other.test/jobs/9')).toMatch(/^[0-9a-f]{32}$/);
  });

  // Descriptions are markdown, and boards write the same list either way. Read raw, the
  // numbers are words: these two sit 24 bits apart, past SIMHASH_THRESHOLD's default 16.
  it('merges a copy that numbers its list into one that bullets it', async () => {
    const intro =
      'We are hiring a frontend engineer to build our merchant portal with React and TypeScript.';
    const skills = [
      'React',
      'TypeScript',
      'Node.js',
      'GraphQL',
      'Playwright',
      'Storybook',
      'CSS modules',
      'Web vitals',
      'Accessibility',
      'Design tokens',
      'Code review',
      'On-call rotation',
    ];
    const listed = (marker: (i: number) => string) =>
      [intro, '', ...skills.map((d, i) => `${marker(i)}${d}`)].join('\n');
    const first = await classify({ description: listed(() => '-   ') });
    const dup = await classify(
      { url: 'https://other.test/jobs/10', description: listed((i) => `${i + 1}.  `) },
      'other',
    );
    expect(dup).toMatchObject({ status: 'duplicate', duplicateOf: first.row.id });
  });

  it('drops a repost of an imported fingerprint and takes the imported URL along', async () => {
    const imported = 'https://legacy.test/jobs/1';
    getDb()
      .prepare('INSERT INTO urls (url, simhash, last_seen_at) VALUES (?, ?, 1)')
      .run(imported, computeSimhash(`Senior React Developer\n${description}`));
    const out = await classify({ description });
    expect(out.status).toBe('dropped');
    expect(out.reason).toMatch(/simhash/);
    expect(findUrl(imported)?.jobId).toBe(out.row.id);
  });

  // Counted per occurrence, the words every posting uses outvoted each posting's own: on the
  // 2026-09-27 store, unrelated long postings sat 5-10 bits apart and merged.
  it('keeps apart two postings that share only common words', async () => {
    const common = 'the and to of a in you we our for with on is are be as will your this that';
    const posting = (own: string) =>
      own
        .split(' ')
        .map((word) => `${word} ${common}`)
        .join('\n');
    await classify({
      description: posting(
        'dashboards checkout storybook playwright accessibility merchant portal components',
      ),
    });
    const other = await classify(
      {
        url: 'https://other.test/jobs/11',
        description: posting(
          'airflow pipelines warehouse snowflake kafka streaming ingestion lakehouse',
        ),
      },
      'other',
    );
    expect(other.status).toBe('passed');
  });

  it('never matches a requeued job against its own fingerprint', async () => {
    const first = await classify({ description });
    getDb().prepare('UPDATE jobs SET status = ? WHERE id = ?').run('pending', first.row.id);
    const row = claimNextJob()!;
    const again = await classifyJob(row, JSON.parse(row.facts) as JobFacts);
    expect(again.status).toBe('passed');
  });
});
