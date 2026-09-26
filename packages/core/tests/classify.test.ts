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
vi.mock('#src/notifier.js', () => ({ notifyDesktop: vi.fn(), sendEntryTelegram: vi.fn() }));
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
}));

import { classifyJob } from '#src/classify.js';
import { config } from '#src/config.js';
import { closeDb, getDb, openDb } from '#src/db.js';
import { filterLinks, getJob, submitJob } from '#src/jobs.js';
import type { JobRow } from '#src/jobs.js';
import * as ollama from '#src/ollama.js';
import { claimNextJob, completeJob, mergeJob } from '#src/queue.js';
import { computeSimhash, findUrl } from '#src/urls.js';
import type { ClassifyOutcome, JobFacts } from '#src/types.js';

const URL_A = 'https://example.com/jobs/12345';
const BODY =
  'React developer — senior level — remote — posted 2 days ago. ' +
  'Build customer-facing dashboards in React and TypeScript. '.repeat(20);

const snapshot = {
  keywords: config.keywords,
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
  });
  vi.mocked(ollama.classifyJobLanguageReq).mockResolvedValue(null);
  vi.mocked(ollama.classifyLocationCountry).mockResolvedValue(null);
  Object.assign(config, {
    keywords: ['react', 'typescript'],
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

  it('drops a bot-challenge page before anything else', async () => {
    expect((await classify({ botBlocked: true, text: '' })).reason).toBe('bot-challenge');
  });

  it('drops an empty page', async () => {
    expect((await classify({ text: '' })).reason).toBe('empty-page-text');
  });

  it('drops a page with no keyword in text or title', async () => {
    const out = await classify({ text: 'Plumber wanted in Denver', title: 'Plumber' });
    expect(out.status).toBe('dropped');
    expect(ollama.classifyJobPage).not.toHaveBeenCalled();
  });

  it('applies the work-type policy to what the source parsed', async () => {
    expect((await classify({ workType: 'on-site' })).status).toBe('dropped');
    expect(
      (await classify({ url: 'https://example.com/jobs/2', workTypeSkipUnknown: true })).status,
    ).toBe('dropped');
    expect((await classify({ url: 'https://example.com/jobs/3', workType: 'remote' })).status).toBe(
      'passed',
    );
  });

  it('applies the location policy to what the source parsed', async () => {
    config.excludedLocations = ['india'];
    expect((await classify({ location: 'Pune, India' })).status).toBe('dropped');
    expect((await classify({ url: 'https://example.com/jobs/2', location: 'Berlin' })).status).toBe(
      'passed',
    );
    expect((await classify({ url: 'https://example.com/jobs/3' })).status).toBe('passed');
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
    });
    expect((await classify()).reason).toBe('isRemote=false');
    expect((await classify({ url: 'https://example.com/jobs/2', workType: 'remote' })).status).toBe(
      'passed',
    );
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
