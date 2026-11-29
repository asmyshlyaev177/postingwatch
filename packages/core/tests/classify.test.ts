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
  // The worker chains .catch() on it when TELEGRAM_STREAM_ENTRIES is on in the settings.
  sendEntryTelegram: vi.fn(async () => undefined),
}));
// Deterministic verdicts, no model. Every gate opens unless a test closes it.
vi.mock('#src/llm.js', () => ({
  classifyJobPage: vi.fn(),
  classifyJobRelevance: vi.fn(),
  classifyJobEligibility: vi.fn(),
  classifyJobSalary: vi.fn(),
  classifyIsRemote: vi.fn(),
  classifyJobLanguageReq: vi.fn(),
  classifyLocationCountry: vi.fn(),
  withJobFacts: <T>(fn: () => Promise<T>) => fn(),
  // The worker's model check: nothing to check with the gates mocked.
  llmInUse: () => false,
  getLlmConn: vi.fn(),
}));
// The pre-screen passes everything unless a test makes it drop, so every gate below runs as before.
vi.mock('#src/prescreen.js', () => ({ prescreenJob: vi.fn(async () => null) }));
// A generic page keeps its handler's names unless a test has EXTRACT_MODEL name the job.
vi.mock('#src/job-names.js', () => ({ extractJobNames: vi.fn(async () => null) }));

import { withApplyQuestions } from '#src/apply-questions.js';
import { postingModelText } from '#src/posting-input.js';
import { classifyJob } from '#src/classify.js';
import { config } from '#src/config.js';
import { closeDb, getDb, openDb } from '#src/db.js';
import { ghostOf } from '#src/ghost.js';
import { filterLinks, getJob, submitJob } from '#src/jobs.js';
import type { JobRow } from '#src/jobs.js';
import * as llm from '#src/llm.js';
import * as prescreen from '#src/prescreen.js';
import * as jobNames from '#src/job-names.js';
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
import { GENERIC_HANDLER } from '#src/types.js';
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
  minMonthlySalaryUsd: config.minMonthlySalaryUsd,
  checkLanguageRequirements: config.checkLanguageRequirements,
};

beforeEach(() => {
  openDb(':memory:');
  clearModelOutage();
  vi.clearAllMocks();
  vi.mocked(llm.classifyJobPage).mockResolvedValue({ isJob: true });
  vi.mocked(llm.classifyJobRelevance).mockResolvedValue({ isRelevant: true });
  vi.mocked(llm.classifyJobEligibility).mockResolvedValue({ requiresGovEligibility: false });
  vi.mocked(llm.classifyJobSalary).mockResolvedValue({ belowMinSalary: false });
  vi.mocked(llm.classifyIsRemote).mockResolvedValue({
    isRemote: true,
    geoOk: true,
    kind: 'unspecified',
    locations: [],
    reason: 'test',
  });
  vi.mocked(llm.classifyJobLanguageReq).mockResolvedValue(null);
  vi.mocked(llm.classifyLocationCountry).mockResolvedValue(null);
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
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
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
      expect(llm.classifyJobPage).not.toHaveBeenCalled();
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
      vi.mocked(llm.classifyLocationCountry).mockResolvedValue({ countryCode: 'IN' });
      expect((await classify({ location: 'Kochi' })).reason).toBe('excluded-location');
      await classify({ url: 'https://example.com/jobs/2', location: 'Remote' });
      await classify({ url: 'https://example.com/jobs/3', location: 'Berlin, Germany' });
      expect(llm.classifyLocationCountry).toHaveBeenCalledTimes(1);
    });
  });

  // EXCLUDED_LOCATIONS is a blocklist: a posting placed there drops whatever its text claims.
  describe('a remote posting in an excluded place', () => {
    const anywhere = 'You can work from anywhere in the world. ';
    const inIndia = (extra: Partial<JobFacts> = {}) =>
      classify({
        location: 'Bengaluru, Karnataka, India',
        workTypes: ['remote'],
        description: anywhere + BODY,
        ...extra,
      });

    beforeEach(() => {
      config.excludedLocations = ['india'];
    });

    it('drops at the screen even when its text says it hires from anywhere', async () => {
      expect((await inIndia()).reason).toBe('excluded-location');
      expect(llm.classifyJobPage).not.toHaveBeenCalled();
      expect(llm.classifyIsRemote).not.toHaveBeenCalled();
    });

    it('drops a posting of unknown work type the same way', async () => {
      config.workTypes = ['remote', 'hybrid', 'on-site'];
      expect((await inIndia({ workTypes: undefined })).reason).toBe('excluded-location');
      expect(llm.classifyJobPage).not.toHaveBeenCalled();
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
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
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
    vi.mocked(llm.classifyJobPage).mockResolvedValue({ isJob: false });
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

  // 2026-10-20 review: 8 of 104 passed postings carried a board's remote label over text
  // such as "three days a week in the office" (Docebo) or quarterly in-person "surges" (Coinbase).
  describe('isRemote=false', () => {
    beforeEach(() => {
      Object.assign(config, {
        workTypes: ['remote', 'hybrid', 'on-site'],
        allowedLocations: ['tbilisi', 'georgia'],
      });
      vi.mocked(llm.classifyIsRemote).mockResolvedValue({
        isRemote: false,
        geoOk: true,
        kind: 'unspecified',
        locations: [],
        reason: 'onsite',
      });
    });
    let n = 0;
    const statusOf = async (extra: Partial<JobFacts>) =>
      (await classify({ url: `https://example.com/jobs/remote-${++n}`, ...extra })).reason;

    it.each<[string, Partial<JobFacts>]>([
      ['no work type, a place outside the allowed ones', { location: 'Berlin, Germany' }],
      ["a board's remote label", { workTypes: ['remote'], location: 'United States' }],
      [
        'remote or hybrid, the office outside',
        { workTypes: ['remote', 'hybrid'], location: 'Minsk, Belarus' },
      ],
      ['no place at all', {}],
    ])('drops a posting needing in-person time with %s', async (_, extra) => {
      expect(await statusOf(extra)).toBe('isRemote=false');
    });

    it.each<[string, Partial<JobFacts>]>([
      ['the board lists hybrid there', { workTypes: ['hybrid'], location: 'Tbilisi, Georgia' }],
      ['the place is allowed and no work type is listed', { location: 'Tbilisi, Georgia' }],
      [
        "a board's remote label over an allowed place",
        { workTypes: ['remote'], location: 'Tbilisi' },
      ],
    ])('keeps in-person time where it is accepted: %s', async (_, extra) => {
      expect(await statusOf(extra)).not.toBe('isRemote=false');
    });

    it('drops in-person time in an allowed place when the settings take remote work only', async () => {
      config.workTypes = ['remote'];
      expect(await statusOf({ location: 'Tbilisi, Georgia' })).toBe('isRemote=false');
    });
  });

  it('drops isRelevant=false, but only asks on a body long enough to judge', async () => {
    vi.mocked(llm.classifyJobRelevance).mockResolvedValue({ isRelevant: false });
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
    vi.mocked(llm.classifyJobEligibility).mockResolvedValue({ requiresGovEligibility: true });
    expect((await classify()).status).toBe('dropped');
    vi.mocked(llm.classifyJobEligibility).mockResolvedValue({ requiresGovEligibility: false });
    vi.mocked(llm.classifyJobSalary).mockResolvedValue({ belowMinSalary: true });
    expect((await classify({ url: 'https://example.com/jobs/2' })).reason).toBe(
      'belowMinSalary=true',
    );
  });

  it('withholds a job the employer will not hire here instead of dropping it', async () => {
    vi.mocked(llm.classifyIsRemote).mockResolvedValue({
      isRemote: true,
      geoOk: false,
      kind: 'limited',
      locations: ['United States'],
      reason: 'geo[United States]',
    });
    expect(await classify()).toMatchObject({
      status: 'geo',
      reason: 'geo[United States]',
      locations: ['United States'],
    });
  });

  it('keeps a job when the remote gate answers nothing (fail-open)', async () => {
    vi.mocked(llm.classifyIsRemote).mockResolvedValue(null);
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

    // The stored row, not the view: GHOST_AS_DROPPED in the settings would rename the status.
    const stored = (id: number) =>
      getDb().prepare('SELECT status, reason FROM jobs WHERE id = ?').get(id) as Pick<
        JobRow,
        'status' | 'reason'
      >;

    // 2026-09-28: a merged call that timed out after 120 s dropped a real
    // LinkedIn posting as isJob=false; 18 of 54 such drops in two days were timeouts.
    it('tries it again rather than dropping it as isJob=false, saying why', async () => {
      // As the model layer does: it reports the failure, then answers null.
      vi.mocked(llm.classifyJobPage).mockImplementationOnce(async () => {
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
      expect(llm.classifyJobPage).toHaveBeenCalledTimes(2);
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
      vi.mocked(llm.classifyJobPage).mockImplementation(async (url) => {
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
      vi.mocked(llm.classifyJobPage).mockImplementation(async () => {
        noteModelError('OpenRouter 400: z-ai/glm-5.3-flash1 is not a valid model ID', true);
        return null;
      });
      const ids = [1, 2].map((n) => queue(`https://example.com/jobs/${n}`));
      const run = runWorker();
      await run.until(() => run.held.length === 1);
      await run.worker.stop();

      // The same answer every time: no second try, and no second job to wait for.
      expect(run.held).toEqual([[ids[0]]]);
      expect(llm.classifyJobPage).toHaveBeenCalledTimes(1);
      expect(getModelOutage()).toMatchObject({
        jobs: 1,
        lastError: 'OpenRouter 400: z-ai/glm-5.3-flash1 is not a valid model ID',
      });
    });

    // Refusals from jobs other loops were already asking about re-declared the outage, and a
    // new `since` opened the dashboard's alert again after it was closed.
    it('marks the model down once, whatever the other loops were asking at the time', async () => {
      vi.mocked(llm.classifyJobPage).mockImplementation(async () => {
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

      expect(llm.classifyJobPage).toHaveBeenCalledTimes(3);
      expect(run.held).toEqual([[ids[0]]]);
      expect(getModelOutage()).toMatchObject({ jobs: 1 });
    });

    it('marks one it never answers failed after three tries, saying why', async () => {
      vi.mocked(llm.classifyJobPage).mockResolvedValue(null);
      const id = queue(URL_A);
      const run = runWorker();
      await run.until(() => run.settled.length === 1);
      await run.worker.stop();
      expect(stored(id)).toEqual({ status: 'failed', reason: 'no answer from the model' });
      expect(run.settled).toEqual([{ id, status: null }]);
      expect(run.held).toEqual([]);
      expect(llm.classifyJobPage).toHaveBeenCalledTimes(3);
    });

    it('holds the queue after two jobs in a row, until a fetch run clears it', async () => {
      vi.mocked(llm.classifyJobPage).mockResolvedValue(null);
      const ids = [1, 2, 3].map((n) => queue(`https://example.com/jobs/${n}`));
      const run = runWorker();
      await run.until(() => run.held.length === 1);

      expect(run.held).toEqual([ids.slice(0, 2)]);
      expect(getModelOutage()).toMatchObject({ jobs: 2 });
      // Queued again rather than failed: the model was down, not the postings.
      expect(ids.map(stored)).toEqual(ids.map(() => ({ status: 'pending', reason: null })));
      // Held: the third job never reaches the model.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(llm.classifyJobPage).toHaveBeenCalledTimes(6);

      vi.mocked(llm.classifyJobPage).mockResolvedValue({ isJob: true });
      clearModelOutage();
      run.worker.kick();
      await run.until(() => ids.every((id) => stored(id).status === 'passed'));
      await run.worker.stop();
    });

    it('starts the count again after a job the model answers', async () => {
      // As the model layer does: a usable answer ends the streak.
      vi.mocked(llm.classifyJobPage).mockImplementation(async (url) => {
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
      vi.mocked(llm.classifyJobPage).mockResolvedValue(null);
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
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
  });
});

describe('the pre-screen ahead of the model gates', () => {
  const gatesSent = () => vi.mocked(prescreen.prescreenJob).mock.calls[0][2];

  it('drops on its verdict without asking the main model', async () => {
    vi.mocked(prescreen.prescreenJob).mockResolvedValueOnce({
      field: 'isRemote',
      probability: 0.05,
    });
    const out = await classify();
    expect(out).toMatchObject({ status: 'dropped', reason: 'prescreen:isRemote' });
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
    expect(llm.classifyJobLanguageReq).not.toHaveBeenCalled();
  });

  it('leaves the model gates to decide when it has no verdict', async () => {
    vi.mocked(llm.classifyJobPage).mockResolvedValue({ isJob: false });
    expect((await classify()).reason).toBe('isJob=false');
    expect(prescreen.prescreenJob).toHaveBeenCalledTimes(1);
    expect(llm.classifyJobPage).toHaveBeenCalledTimes(1);
  });

  it('runs after the language detector, so a German page never reaches it', async () => {
    const german = 'Wir suchen einen erfahrenen React Entwickler für unser Team in Berlin. '.repeat(
      20,
    );
    expect((await classify({ text: german })).reason).toMatch(/^lang=/);
    expect(prescreen.prescreenJob).not.toHaveBeenCalled();
  });

  it('asks every gate the model would drop on, by default', async () => {
    Object.assign(config, { minMonthlySalaryUsd: 5000, checkLanguageRequirements: true });
    await classify();
    expect(gatesSent()).toEqual({
      isRemote: true,
      requiresOtherLanguage: true,
      belowMinSalary: true,
    });
  });

  // At P < 0.15 under a remote label, 12 of 13 drops in the 2026-10-20 review were right; the
  // 13th was a Mexico-only telework role the geo gate held anyway.
  it("asks the remote gate under a board's remote label", async () => {
    await classify({ workTypes: ['remote'] });
    expect(gatesSent()).toMatchObject({ isRemote: true });
  });

  it('skips the remote gate where in-person work is accepted', async () => {
    Object.assign(config, { workTypes: ['remote', 'hybrid'], allowedLocations: ['tbilisi'] });
    await classify({ workTypes: ['hybrid'], location: 'Tbilisi, Georgia' });
    expect(gatesSent()).toMatchObject({ isRemote: false });
  });

  it('skips the salary gate with no minimum salary', async () => {
    config.minMonthlySalaryUsd = 0;
    await classify();
    expect(gatesSent()).toMatchObject({ belowMinSalary: false });
  });

  it('skips the language gate when language requirements are not checked', async () => {
    config.checkLanguageRequirements = false;
    await classify();
    expect(gatesSent()).toMatchObject({ requiresOtherLanguage: false });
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

describe('copies of one text, where a free check dropped one', () => {
  const description =
    'Own the dispatch console our fleet operators use all day, in React and TypeScript. '.repeat(
      10,
    );
  const onSiteInDubai: Partial<JobFacts> = {
    description,
    workTypes: ['on-site'],
    location: 'Dubai, Dubai, United Arab Emirates',
  };
  const COPY_URL = 'https://other.test/jobs/view/2';
  const classifyCopy = (extra: Partial<JobFacts>) =>
    classify({ url: COPY_URL, description, ...extra }, 'other');
  const shown = (out: ClassifyOutcome) => JSON.stringify(out, ['status', 'reason', 'duplicateOf']);
  /** The jobs a job's `sibling` signal names: the same text kept as another listing among them. */
  const siblingsOf = (id: number) =>
    ghostOf(id)
      ?.signals.find((signal) => signal.id === 'sibling')
      ?.jobs?.map((job) => job.id) ?? [];

  beforeEach(() => {
    Object.assign(config, {
      workTypes: ['remote', 'hybrid', 'on-site'],
      allowedLocations: ['tbilisi', 'georgia'],
    });
  });

  it('fingerprints a posting the place rules drop, without asking the model', async () => {
    const out = await classify(onSiteInDubai);
    expect(out).toMatchObject({ status: 'dropped', reason: 'not-allowed-location' });
    expect(storedSimhash(URL_A)).toMatch(/^[0-9a-f]{32}$/);
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
  });

  // 2026-10-05: the extension sent a posting on site in Dubai, then the fetcher read it from
  // LinkedIn's guest page, which shows no workplace type and names the city in Arabic. It passed.
  it('drops a copy that states no work type as its twin was dropped', async () => {
    const twin = await classify(onSiteInDubai);
    const copy = await classifyCopy({ location: 'دبي' });
    expect(copy, shown(copy)).toMatchObject({
      status: 'dropped',
      reason: 'not-allowed-location',
    });
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
    expect(siblingsOf(copy.row.id)).toEqual([twin.row.id]);
    expect(siblingsOf(twin.row.id)).toEqual([copy.row.id]);
  });

  it('reads the place off its twin when the copy names none', async () => {
    await classify(onSiteInDubai);
    const copy = await classifyCopy({ workTypes: ['on-site'] });
    expect(copy, shown(copy)).toMatchObject({
      status: 'dropped',
      reason: 'not-allowed-location',
    });
  });

  it.each<[string, Partial<JobFacts>]>([
    ['remote in the same country', { workTypes: ['remote'], location: 'United Arab Emirates' }],
    ['on site in an allowed city', { workTypes: ['on-site'], location: 'Tbilisi, Georgia' }],
  ])('classifies a copy %s on its own, and passes it', async (_case, facts) => {
    const twin = await classify(onSiteInDubai);
    const copy = await classifyCopy(facts);
    expect(copy, shown(copy)).toMatchObject({ status: 'passed' });
    expect(getJob(twin.row.id)?.status).toBe('dropped');
    expect(llm.classifyJobPage).toHaveBeenCalledTimes(1);
    expect(siblingsOf(copy.row.id)).toEqual([twin.row.id]);
    expect(siblingsOf(twin.row.id)).toEqual([copy.row.id]);
  });

  // The other order: the copy stating less came first and was sent. The one on site in Dubai
  // comes after and is dropped, and the sent one stays sent; each names the other.
  it('records a copy the place rules drop beside a twin already sent, which stays sent', async () => {
    const twin = await classify({ description, location: 'دبي' });
    expect(twin.status).toBe('passed');
    const copy = await classifyCopy(onSiteInDubai);
    expect(copy).toMatchObject({ status: 'dropped', reason: 'not-allowed-location' });
    expect(getJob(twin.row.id)?.status).toBe('passed');
    expect(siblingsOf(copy.row.id)).toEqual([twin.row.id]);
    expect(siblingsOf(twin.row.id)).toEqual([copy.row.id]);
    // The twin's row changed with it, so the outcome names it for the dashboards.
    expect(copy.siblings).toEqual([twin.row.id]);
  });

  it('counts each copy kept apart as a sibling, like any other listing', async () => {
    const twin = await classify(onSiteInDubai);
    const board = await classifyCopy({ location: 'دبي' });
    const remote = await classify(
      { url: 'https://third.test/jobs/3', description, workTypes: ['remote'], location: 'Qatar' },
      'third',
    );
    expect(remote.status).toBe('passed');
    expect(ghostOf(remote.row.id)?.signals).toContainEqual(
      expect.objectContaining({ id: 'sibling', count: 2 }),
    );
    expect(siblingsOf(remote.row.id)).toEqual([twin.row.id, board.row.id]);
    expect(siblingsOf(twin.row.id)).toEqual([board.row.id, remote.row.id]);
  });

  it("passes an employer's posting whose text a blacklisted agency reposted", async () => {
    config.blacklistedCompanies = ['Repost Agency'];
    await classify({ description, company: 'Repost Agency' });
    expect(storedSimhash(URL_A)).toMatch(/^[0-9a-f]{32}$/);
    const original = await classifyCopy({ company: 'Acme' });
    expect(original, shown(original)).toMatchObject({ status: 'passed' });
  });

  it('merges a copy into a twin the model dropped, without asking the model again', async () => {
    vi.mocked(llm.classifyJobRelevance).mockResolvedValueOnce({ isRelevant: false });
    const twin = await classify({ description });
    expect(twin).toMatchObject({ status: 'dropped', reason: 'isRelevant=false' });
    const copy = await classifyCopy({});
    expect(copy).toMatchObject({ status: 'duplicate', duplicateOf: twin.row.id });
    expect(copy).not.toHaveProperty('siblings');
    expect(llm.classifyJobPage).toHaveBeenCalledTimes(1);
    expect(siblingsOf(twin.row.id)).toEqual([]);
  });
});

describe('a posting with an apply form', () => {
  const DESCRIPTION =
    'Build customer-facing dashboards in React and TypeScript for our remote team. '.repeat(5);
  const FORM = [{ label: 'Are you legally authorized to work in the U.S.?', isRequired: true }];

  it('puts the listing, then the form, ahead of the posting in every model gate', async () => {
    await classify({ description: DESCRIPTION, applyQuestions: FORM });
    const listing = { title: 'Senior React Developer', company: 'Acme' };
    const input = postingModelText(DESCRIPTION, listing, FORM);
    expect(vi.mocked(prescreen.prescreenJob).mock.calls[0][1]).toBe(
      withApplyQuestions(DESCRIPTION, FORM),
    );
    for (const gate of [
      llm.classifyJobLanguageReq,
      llm.classifyJobPage,
      llm.classifyIsRemote,
      llm.classifyJobRelevance,
      llm.classifyJobEligibility,
      llm.classifyJobSalary,
    ]) {
      expect(gate).toHaveBeenCalledWith(URL_A, input);
    }
  });

  // An English form on a German posting outweighs it by length; the screen judges the posting.
  it('screens the language on the posting alone', async () => {
    const german =
      'Wir suchen einen erfahrenen Frontend-Entwickler für unser Team in Berlin. Du entwickelst ' +
      'moderne Webanwendungen mit React und TypeScript und arbeitest eng mit Produkt und Design zusammen. ';
    const englishForm = Array.from({ length: 12 }, (_, i) => ({
      label: `Are you authorized to work in the country where this job is located, question ${i}?`,
      isRequired: true,
    }));
    const out = await classify({
      text: german.repeat(3),
      description: german.repeat(3),
      applyQuestions: englishForm,
    });
    expect(out).toMatchObject({ status: 'dropped', reason: 'lang=description=DE' });
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
  });
});

describe('a page no board handler knows', () => {
  const ENGLISH_LD =
    'We are hiring a senior React and TypeScript engineer to build customer dashboards with our ' +
    'product team, owning features from design to production. ';
  const GERMAN_PAGE =
    'Wir suchen einen erfahrenen Frontend-Entwickler für unser Team in Berlin. Du entwickelst ' +
    'moderne Webanwendungen mit React und TypeScript und arbeitest eng mit Produkt und Design zusammen. ';
  const generic = (extra: Partial<JobFacts> = {}) =>
    classify({
      handler: GENERIC_HANDLER,
      title: 'Infinite Possibilities. One Team',
      company: 'admin@gmail.com',
      description: ENGLISH_LD.repeat(3),
      ...extra,
    });
  const named = (names: { title?: string; company?: string }) =>
    vi.mocked(jobNames.extractJobNames).mockResolvedValue(names);

  it('screens the language on the page text, not the JSON-LD description', async () => {
    const out = await generic({ text: GERMAN_PAGE.repeat(3) });
    expect(out, JSON.stringify(out)).toMatchObject({
      status: 'dropped',
      reason: 'lang=pageText=DE',
    });
  });

  it('stores a drop under the names EXTRACT_MODEL gave', async () => {
    named({ title: 'Senior React Developer', company: 'Indium' });
    vi.mocked(llm.classifyJobPage).mockResolvedValue({ isJob: false });
    const out = await generic();
    expect(out, JSON.stringify(out)).toMatchObject({
      status: 'dropped',
      reason: 'isJob=false',
      title: 'Senior React Developer',
      company: 'Indium',
    });
  });

  it('drops an extracted company on BLACKLISTED_COMPANIES', async () => {
    config.blacklistedCompanies = ['Indium'];
    named({ title: 'Senior React Developer', company: 'Indium' });
    const out = await generic();
    expect(out, JSON.stringify(out)).toMatchObject({
      status: 'dropped',
      reason: 'blacklisted-company=Indium',
      company: 'Indium',
    });
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
  });

  it('drops an extracted title holding a stop word', async () => {
    named({ title: 'Senior Angular Developer', company: 'Indium' });
    const out = await generic();
    expect(out, JSON.stringify(out)).toMatchObject({
      status: 'dropped',
      reason: 'stop-word=Angular',
      title: 'Senior Angular Developer',
    });
    expect(llm.classifyJobPage).not.toHaveBeenCalled();
  });

  // A Telegram message names no title or company, as a careers page names no reliable one.
  it('names a posting its source left untitled, and not one a board titled', async () => {
    named({ title: 'Senior Angular Developer', company: 'Indium' });
    const untitled = await classify({ handler: 'telegram', title: undefined, company: undefined });
    expect(untitled, JSON.stringify(untitled)).toMatchObject({
      status: 'dropped',
      reason: 'stop-word=Angular',
      title: 'Senior Angular Developer',
    });
    vi.mocked(jobNames.extractJobNames).mockClear();
    await classify({ url: 'https://example.com/jobs/67890', handler: 'nvb' });
    expect(jobNames.extractJobNames).not.toHaveBeenCalled();
  });
});
