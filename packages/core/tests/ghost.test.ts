import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { config } from '#src/config.js';
import { closeDb, getDb, openDb } from '#src/db.js';
import {
  backfillGhosts,
  checkGhostByModel,
  rejudgeGhosts,
  listRecheckCandidates,
  recordRecheck,
  titleKey,
} from '#src/ghost.js';
import type { GhostAssessment } from '#src/ghost.js';
import { getJob, submitJob } from '#src/jobs.js';
import { AnswerCutError } from '#src/llm.js';

const askModel = vi.hoisted(() => vi.fn());
vi.mock('#src/llm.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#src/llm.js')>()),
  askModel: (...args: unknown[]) => askModel(...args) as Promise<string>,
}));
import { completeJob } from '#src/queue.js';
import { CLOSED_SKIP_REASON } from '#src/types.js';
import type { JobFacts } from '#src/types.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const AT = Date.UTC(2026, 8, 23, 12);
const SITE = 'www.linkedin.com';
const BODY =
  'We build customer dashboards in React and TypeScript for a small product team. '.repeat(4);
/** What LinkedIn's posting generator writes; job 3427 on record reads like this. */
const GENERATED = [
  'Company Description HexWorld Solutions GmbH is a technology company based in Dresden,',
  'focused on streamlining operations for industrial site stakeholders.',
  'Role Description This is a full-time remote role for a Senior Front End Developer,',
  'who will build interfaces in React and TypeScript.',
  'Qualifications Experience with React, TypeScript and modern tooling.',
].join(' ');

let n = 0;
const facts = (extra: Partial<JobFacts> = {}): JobFacts => ({
  url: `https://${SITE}/jobs/view/${++n}/`,
  site: SITE,
  title: `Frontend Engineer ${n}`,
  company: 'Acme',
  text: BODY,
  description: BODY,
  ...extra,
});

/** Submitted the way the API does, `daysBefore` days ahead of AT. */
function queue(extra: Partial<JobFacts> = {}, daysBefore = 0) {
  const result = submitJob(facts(extra), AT - daysBefore * DAY);
  if (result.status !== 'queued') throw new Error('expected queued');
  return result;
}

const assess = (extra: Partial<JobFacts> = {}, daysBefore = 0): GhostAssessment =>
  queue(extra, daysBefore).ghost;

const ids = (a: GhostAssessment) => a.signals.map((s) => s.id);

const snapshot = { relevanceMinChars: config.relevanceMinChars };

beforeEach(() => {
  openDb(':memory:');
  config.relevanceMinChars = 800;
});

afterEach(() => {
  Object.assign(config, snapshot);
  closeDb();
});

describe('a closure', () => {
  const posted = (hoursBefore: number, at = AT) => new Date(at - hoursBefore * HOUR).toISOString();
  const lookedAt = (id: number) =>
    (
      getDb().prepare('SELECT rechecked_at FROM jobs WHERE id = ?').get(id) as {
        rechecked_at: number | null;
      }
    ).rechecked_at;

  it('within days of posting is a ghost, once a second look finds it', () => {
    const job = queue({ posted: posted(1) });
    const found = {
      verdict: 'ghost',
      signals: [{ id: 'closed', detail: 'within 6 hours of posting' }],
    };
    expect(recordRecheck(job.id, true, AT + 5 * HOUR)).toEqual(found);
    expect(getJob(job.id)?.ghost).toEqual(found);
    expect(lookedAt(job.id)).toBe(AT + 5 * HOUR);
  });

  it('found later than three days after posting says nothing, nor does a posting still open', () => {
    const late = queue({ posted: posted(1) });
    expect(recordRecheck(late.id, true, AT + 4 * DAY)).toEqual({ verdict: 'clear', signals: [] });
    const open = queue({ posted: posted(1) });
    expect(recordRecheck(open.id, false, AT + 5 * HOUR)).toEqual({ verdict: 'clear', signals: [] });
    expect(lookedAt(open.id)).toBe(AT + 5 * HOUR);
    const undated = queue({ posted: undefined });
    expect(recordRecheck(undated.id, true, AT + HOUR)?.signals).toEqual([]);
    expect(recordRecheck(999, true)).toBeNull();
  });

  it('the first look already found is read at submit', () => {
    expect(assess({ posted: posted(1), skipReason: CLOSED_SKIP_REASON })).toEqual({
      verdict: 'ghost',
      signals: [{ id: 'closed', detail: 'within 1 hour of posting' }],
    });
    expect(ids(assess({ posted: posted(4 * 24), skipReason: CLOSED_SKIP_REASON }))).toEqual([]);
  });

  // The reader that opens a posting on record and finds it closed has looked again.
  it('is recorded when a known URL comes back closed', () => {
    const job = queue({ posted: posted(1) });
    const url = getJob(job.id)?.url ?? '';
    const again = submitJob(facts({ url, skipReason: CLOSED_SKIP_REASON }), AT + 3 * HOUR);
    expect(again).toEqual({
      status: 'known',
      id: job.id,
      ghost: { verdict: 'ghost', signals: [{ id: 'closed', detail: 'within 4 hours of posting' }] },
      jobStatus: 'pending',
    });
    expect(lookedAt(job.id)).toBe(AT + 3 * HOUR);
  });

  it('is looked for on notified postings of the site, once a day while a closure would still be soon', () => {
    const now = AT + 5 * HOUR;
    const fresh = queue({ posted: posted(1) });
    const geo = queue({ posted: posted(1), site: 'www.google.com' });
    const dropped = queue({ posted: posted(1) });
    const old = queue({ posted: posted(4 * 24) });
    const recent = queue({ posted: posted(0, AT + 4 * HOUR) }, -4 / 24);
    completeJob(fresh.id, { status: 'passed' });
    completeJob(geo.id, { status: 'geo', reason: 'geo', locations: ['Brazil'] });
    completeJob(dropped.id, { status: 'dropped', reason: 'age>7d' });
    completeJob(old.id, { status: 'passed' });
    completeJob(recent.id, { status: 'passed' });
    const named = (site: string, at: number) => listRecheckCandidates(site, at).map((c) => c.id);

    expect(listRecheckCandidates(SITE, now)).toEqual([
      { id: fresh.id, url: getJob(fresh.id)?.url },
    ]);
    expect(named('www.google.com', now)).toEqual([geo.id]);
    recordRecheck(fresh.id, false, now);
    expect(named(SITE, now)).toEqual([]);
    // A day on, the fresh one is due again and the recent one has aged into the window.
    expect(named(SITE, now + 21 * HOUR)).toEqual([fresh.id, recent.id]);
    recordRecheck(fresh.id, true, now + 21 * HOUR);
    expect(named(SITE, now + 42 * HOUR)).toEqual([recent.id]);
  });
});

describe('an intermediary', () => {
  // Each phrase is from a posting on record by a board or an agency relaying a role.
  it.each([
    [
      'This position is listed on behalf of a partner company, who manages all applications.',
      'listed on behalf of',
    ],
    ["We're hiring on behalf of a Haystack partner!", 'hiring on behalf of'],
    ['Our client is a fast-growing fintech in Berlin.', 'Our client is'],
    [
      'A leading technology company is seeking an innovative Web Frontend Engineer.',
      'A leading technology company is seeking',
    ],
    [
      'Look no further than Lemon.io, the marketplace that connects you with startups.',
      'the marketplace that connects',
    ],
    [
      "We're partnering with an AI startup to hire their first engineer.",
      "We're partnering with an",
    ],
  ])('reads "%s"', (sentence, phrase) => {
    expect(assess({ description: `${BODY} ${sentence}` }).signals).toEqual([
      { id: 'intermediary', detail: phrase },
    ]);
  });

  it.each([
    'Our clients rely on the platform every day.',
    'On behalf of the company, thank you for applying.',
    'Acme is looking for a Senior Engineer to join the team.',
    'You will work with our partners in marketing and sales.',
    'This role sits with our client success team.',
  ])('leaves out "%s"', (sentence) => {
    expect(assess({ description: `${BODY} ${sentence}` }).signals).toEqual([]);
  });

  it('is a ghost on its own', () => {
    expect(assess({ description: `${BODY} Our client is a bank.` }).verdict).toBe('ghost');
  });
});

describe('a repost', () => {
  it("reads LinkedIn's posted line", () => {
    expect(assess({ posted: 'Reposted 19 hours ago' }).signals).toEqual([
      { id: 'reposted', detail: 'Reposted 19 hours ago' },
    ]);
  });

  // Wellfound runs the label into the word before it: "Full TimeReposted: today".
  it('reads the label at the head of the page text, whatever runs into it', () => {
    const text = `Staff Engineer $150k|Remote|Full TimeReposted: today• Recruiter recently active ${BODY}`;
    expect(assess({ text }).signals).toEqual([{ id: 'reposted', detail: 'Reposted: today' }]);
  });

  // A board's page lists other postings below this one, each with its own label.
  it('ignores a label far down the page', () => {
    const text = `${BODY}${BODY}${BODY} Similar jobs: Backend Engineer · Reposted 2 days ago`;
    expect(assess({ text }).signals).toEqual([]);
  });

  it('is not a ghost on its own', () => {
    expect(assess({ posted: 'Reposted 2 hours ago' }).verdict).toBe('clear');
  });
});

describe('a stale posting', () => {
  // A backfilled row reached us long ago: measured from today, all of it is stale.
  it('counts the days to when the job reached us, not to today', () => {
    const reached = 400;
    const posted = (daysEarlier: number) =>
      new Date(AT - (reached + daysEarlier) * DAY).toISOString();
    expect(ids(assess({ posted: posted(10) }, reached))).toEqual([]);
    expect(assess({ posted: posted(45) }, reached).signals).toEqual([
      { id: 'stale', detail: '45 days' },
    ]);
  });

  it('reads a relative date against the same moment', () => {
    expect(assess({ posted: '2 months ago' }, 400).signals).toEqual([
      { id: 'stale', detail: expect.stringMatching(/^6\d days$/) },
    ]);
  });

  it('starts at 30 days', () => {
    expect(ids(assess({ posted: new Date(AT - 29 * DAY).toISOString() }))).toEqual([]);
    expect(ids(assess({ posted: new Date(AT - 30 * DAY).toISOString() }))).toEqual(['stale']);
  });

  it('keeps a date it cannot parse out of it', () => {
    expect(ids(assess({ posted: 'Be an early applicant' }))).toEqual([]);
  });

  it('is a ghost on its own', () => {
    expect(assess({ posted: '3 months ago' }).verdict).toBe('ghost');
  });
});

describe('an evergreen posting', () => {
  // Each sentence is from a posting on record that said it was no live vacancy.
  it.each([
    ['This is not a single live vacancy.', 'not a single live vacancy'],
    [
      'Note: We are not actively hiring for this role at this time.',
      'not actively hiring for this role',
    ],
    [
      'Even if there isn’t any immediate position available, apply.',
      'isn’t any immediate position',
    ],
    ['While we currently have no open positions, we welcome you.', 'have no open positions'],
    [
      'The following posting is a pipeline requisition, meant to accumulate candidates.',
      'pipeline requisition',
    ],
    [
      'Because this is an evergreen talent-pool search covering multiple companies.',
      'evergreen talent',
    ],
    ['Building a Talent Pool: AI-Native Full-stack Developers.', 'Building a Talent Pool'],
    [
      'As this role is part of our ongoing talent pool, response times vary.',
      'part of our ongoing talent pool',
    ],
    [
      'Under this general application, you will be considered for several tracks.',
      'general application',
    ],
    [
      'We are always accepting applications from strong engineers.',
      'always accepting applications',
    ],
  ])('reads "%s"', (sentence, phrase) => {
    expect(assess({ description: `${BODY} ${sentence}` }).signals).toEqual([
      { id: 'evergreen', detail: phrase },
    ]);
  });

  // Each of these matched a broader phrase list on hundreds of real postings.
  it.each([
    'With your consent, we may consider you for future opportunities.',
    "Perhaps this job doesn't fit your background? Join our talent community!",
    "We're always looking for talented, passionate professionals to join us.",
    'Airbnb is committed to working with the broadest talent pool possible.',
    'We want product judgment and the experience to back it, not a specific job title.',
    'We are not currently hiring in California or New York.',
    'Maintain evergreen system documentation for the platform.',
  ])('leaves out "%s"', (sentence) => {
    expect(assess({ description: `${BODY} ${sentence}` }).signals).toEqual([]);
  });

  it('is a ghost on its own', () => {
    expect(assess({ description: `${BODY} This is not a single live vacancy.` }).verdict).toBe(
      'ghost',
    );
  });
});

describe("LinkedIn's generated description", () => {
  it('is recognised by its three headings', () => {
    expect(assess({ description: GENERATED }).signals).toEqual([{ id: 'template' }]);
    expect(ids(assess({ description: GENERATED.replace('Role Description', 'The role') }))).toEqual(
      [],
    );
  });

  it('is a ghost only with another signal', () => {
    expect(assess({ description: GENERATED }).verdict).toBe('clear');
    expect(assess({ description: GENERATED, posted: 'Reposted 1 hour ago' })).toEqual({
      verdict: 'ghost',
      signals: [{ id: 'reposted', detail: 'Reposted 1 hour ago' }, { id: 'template' }],
    });
  });
});

describe('a sibling', () => {
  const HEXWORLD = 'HexWorld Solutions GmbH';

  // Jobs 1954 and 3427 on record: one company, two days apart, both generated,
  // both closed within the hour.
  it('makes the HexWorld pair a likely ghost', () => {
    const first = submitJob(
      facts({ title: 'Frontend Engineer (Software)', company: HEXWORLD, description: GENERATED }),
      AT - 2 * DAY,
    );
    expect(first).toMatchObject({ ghost: { verdict: 'clear', signals: [{ id: 'template' }] } });
    const second = assess({
      title: 'Senior Front End Developer',
      company: 'hexworld solutions gmbh ',
      description: GENERATED,
    });
    expect(second).toEqual({
      verdict: 'ghost',
      signals: [
        { id: 'template' },
        {
          id: 'sibling',
          detail: `#${first.id} Frontend Engineer (Software)`,
          jobs: [{ id: first.id, title: 'Frontend Engineer (Software)' }],
        },
      ],
    });
  });

  it('is one to sixty days older, on the same site', () => {
    const role = { title: 'React Developer', company: 'Scoutit' };
    assess(role, 0.5);
    assess({ ...role, site: 'www.google.com' }, 3);
    assess(role, 61);
    expect(ids(assess(role))).toEqual([]);

    assess(role, 60);
    expect(ids(assess(role))).toEqual(['sibling']);
  });

  // The job page links each earlier listing, so the signal names them as data as well as in
  // its text; however many there are, they never make a ghost alone.
  it('names every earlier listing, and stays clear on them alone', () => {
    const role = { title: 'React Developer', company: 'Scoutit' };
    const first = queue(role, 4);
    const second = queue(role, 2);
    expect(second.ghost).toEqual({
      verdict: 'clear',
      signals: [
        {
          id: 'sibling',
          detail: `#${first.id} React Developer`,
          jobs: [{ id: first.id, title: 'React Developer' }],
        },
      ],
    });
    expect(assess(role)).toEqual({
      verdict: 'clear',
      signals: [
        {
          id: 'sibling',
          detail: `#${first.id} React Developer, #${second.id} React Developer`,
          count: 2,
          jobs: [
            { id: first.id, title: 'React Developer' },
            { id: second.id, title: 'React Developer' },
          ],
        },
      ],
    });
  });

  // A page whose body never parsed is a listing nobody read: not a copy to count.
  it('counts only earlier listings with a parsed body', () => {
    const role = { title: 'React Developer', company: 'Phenom' };
    queue({ ...role, description: undefined, text: 'x'.repeat(900) }, 3);
    expect(ids(assess(role))).toEqual([]);
  });

  it('needs a company and a title to compare', () => {
    assess({ title: 'React Developer', company: undefined }, 5);
    expect(ids(assess({ title: 'React Developer', company: undefined }))).toEqual([]);
    assess({ title: undefined, company: 'Acme' }, 5);
    expect(ids(assess({ title: undefined, company: 'Acme' }))).toEqual([]);
  });
});

describe('a title', () => {
  it('compares without seniority, brackets, spelling of the stack or developer/engineer', () => {
    expect(titleKey('Senior Front End Developer')).toBe('frontend engineer');
    expect(titleKey('Frontend Engineer (Software)')).toBe('frontend engineer');
    expect(titleKey('Sr. Full-Stack Developer')).toBe('fullstack engineer');
    expect(titleKey('Back end engineer, Payments')).toBe('backend engineer payments');
  });

  it('keys the closed, spaced and hyphenated spellings of a compound alike', () => {
    expect(new Set(['Front-End', 'front end', 'Frontend'].map(titleKey))).toEqual(
      new Set(['frontend']),
    );
    expect(new Set(['Full-Stack', 'full stack', 'Fullstack'].map(titleKey))).toEqual(
      new Set(['fullstack']),
    );
    expect(new Set(['Back-End', 'back end', 'Backend'].map(titleKey))).toEqual(
      new Set(['backend']),
    );
  });

  // 2026-10-05: a posting relisted four times set its title in bold letters (U+1D5D4 and on),
  // which read as no letters at all, so none of its listings named the others as siblings.
  it('reads a title set in styled letters as the plain one', () => {
    expect(titleKey('𝗙𝗿𝗼𝗻𝘁-𝗘𝗻𝗱 𝗥𝗲𝗮𝗰𝘁.𝗷𝘀 𝗘𝗻𝗴𝗶𝗻𝗲𝗲𝗿')).toBe(titleKey('Front-End React.js Engineer'));
    expect(titleKey('𝗙𝗿𝗼𝗻𝘁-𝗘𝗻𝗱 𝗘𝗻𝗴𝗶𝗻𝗲𝗲𝗿')).toBe('frontend engineer');
  });

  it('keeps what makes two roles different', () => {
    expect(titleKey('Frontend Engineer')).not.toBe(titleKey('Backend Engineer'));
    expect(titleKey('Engineering Manager')).not.toBe(titleKey('Engineer'));
  });
});

describe('the verdict', () => {
  it('is unknown for a page too thin to read, unless the signals already say ghost', () => {
    const thin = { text: 'React developer', description: undefined };
    expect(assess(thin)).toEqual({ verdict: 'unknown', signals: [] });
    expect(assess({ ...thin, posted: 'Reposted 1 hour ago' }).verdict).toBe('unknown');
    expect(assess({ ...thin, posted: '5 months ago' }).verdict).toBe('ghost');
  });

  it('reads a parsed description as a body, whatever the page text', () => {
    expect(assess({ text: 'short', description: BODY }).verdict).toBe('clear');
    expect(assess({ text: 'x'.repeat(800), description: undefined }).verdict).toBe('clear');
  });

  it('is unknown for a vouched-for entry and a bot wall, whatever they say', () => {
    const loud = { posted: '9 months ago', description: `${BODY} Always accepting applications.` };
    expect(assess({ ...loud, skipClassification: true })).toEqual({
      verdict: 'unknown',
      signals: [],
    });
    expect(assess({ ...loud, botWall: 'block' })).toEqual({ verdict: 'unknown', signals: [] });
  });
});

describe('the model check', () => {
  it('keeps a closure recorded while the model was answering', async () => {
    const job = queue({ posted: new Date(AT - HOUR).toISOString() });
    askModel.mockImplementationOnce(async () => {
      recordRecheck(job.id, true, AT + 5 * HOUR);
      return '{"ghost": false, "reason": "A named team."}';
    });

    const after = await checkGhostByModel(job.id);
    expect(ids(after!)).toEqual(['closed', 'model']);
    expect(after?.verdict).toBe('ghost');
  });

  it('adds a ghost answer as a signal that makes the verdict, with its reason', async () => {
    const job = queue();
    askModel.mockResolvedValueOnce('{"ghost": true, "reason": "Hires for an unnamed client."}');

    expect(await checkGhostByModel(job.id)).toEqual({
      verdict: 'ghost',
      signals: [{ id: 'model', detail: 'Hires for an unnamed client.', says: 'ghost' }],
    });
    expect(getJob(job.id)?.ghost?.verdict).toBe('ghost');
    const [prompt, posting, options] = askModel.mock.calls[0] as [string, string, object];
    expect(prompt).toContain('"ghost": true|false');
    expect(posting).toContain('Company: Acme');
    expect(options).toEqual({ maxTokens: 1500 });
  });

  it('keeps a real answer beside the signals without changing the verdict', async () => {
    const job = queue({ posted: 'Reposted 2 hours ago' });
    askModel.mockResolvedValueOnce('{"ghost": false, "reason": "Names its own product."}');

    const after = await checkGhostByModel(job.id);

    expect(after?.verdict).toBe('clear');
    expect(after?.signals).toEqual([
      { id: 'reposted', detail: 'Reposted 2 hours ago' },
      { id: 'model', detail: 'Names its own product.', says: 'real' },
    ]);
  });

  it('replaces an earlier answer on a second ask', async () => {
    const job = queue();
    askModel.mockResolvedValueOnce('{"ghost": true, "reason": "first"}');
    await checkGhostByModel(job.id);
    askModel.mockResolvedValueOnce('{"ghost": false, "reason": "second"}');

    const after = await checkGhostByModel(job.id);

    expect(after?.signals).toEqual([{ id: 'model', detail: 'second', says: 'real' }]);
    expect(after?.verdict).toBe('clear');
  });

  // A reasoning model thinks before it answers; 7 of 20 answers were cut at 400 tokens.
  it('asks once more with twice the room when the answer was cut, then gives up', async () => {
    const job = queue();
    askModel.mockRejectedValueOnce(new AnswerCutError('cut'));
    askModel.mockResolvedValueOnce('{"ghost": false, "reason": "ok"}');
    expect((await checkGhostByModel(job.id))?.signals[0]?.says).toBe('real');
    expect(askModel.mock.calls.at(-1)?.[2]).toEqual({ maxTokens: 3000 });

    askModel.mockRejectedValueOnce(new AnswerCutError('cut'));
    askModel.mockRejectedValueOnce(new AnswerCutError('cut'));
    await expect(checkGhostByModel(job.id)).rejects.toThrow('The model ran long twice; try again.');
  });

  it('refuses an answer that is not a verdict, and names a missing job', async () => {
    const job = queue();
    askModel.mockResolvedValueOnce('{"reason": "no verdict"}');
    await expect(checkGhostByModel(job.id)).rejects.toThrow('no usable answer');
    expect(await checkGhostByModel(999_999)).toBeNull();
  });
});

describe('the re-judge', () => {
  it('clears a stored ghost whose signals no longer reach the score, keeping them', () => {
    const job = queue();
    const twice = JSON.stringify([
      { id: 'sibling', detail: '#1 React Developer, #2 React Developer', count: 2 },
    ]);
    getDb()
      .prepare("UPDATE jobs SET ghost = 'ghost', ghost_signals = ? WHERE id = ?")
      .run(twice, job.id);
    const kept = queue({ posted: '3 months ago' });

    expect(rejudgeGhosts()).toEqual({ cleared: 1 });
    expect(getJob(job.id)?.ghost).toEqual({ verdict: 'clear', signals: JSON.parse(twice) });
    expect(getJob(kept.id)?.ghost?.verdict).toBe('ghost');
    expect(rejudgeGhosts()).toEqual({ cleared: 0 });
  });
});

describe('the backfill', () => {
  /** A row as the code before the check left it: no verdict at all. */
  const forget = (...jobIds: number[]) => {
    for (const id of jobIds) {
      getDb().prepare('UPDATE jobs SET ghost = NULL, ghost_signals = NULL WHERE id = ?').run(id);
    }
  };

  it('assesses the rows from before the check, and only those', () => {
    const stale = queue({ posted: '3 months ago' });
    const clear = queue();
    const untouched = queue({ posted: '3 months ago' });
    forget(stale.id, clear.id);
    getDb().prepare("UPDATE jobs SET ghost_signals = '[]' WHERE id = ?").run(untouched.id);

    expect(backfillGhosts()).toEqual({ assessed: 2, ghosts: 1 });
    expect(getJob(stale.id)?.ghost).toEqual(stale.ghost);
    expect(getJob(clear.id)?.ghost).toEqual({ verdict: 'clear', signals: [] });
    expect(getJob(untouched.id)?.ghost).toEqual({ verdict: 'ghost', signals: [] });
    expect(backfillGhosts()).toEqual({ assessed: 0, ghosts: 0 });
  });

  // Rows reached us over months; the window is each row's own, not today's.
  it('finds siblings among older rows, dated when each row reached us', () => {
    const role = { title: 'Frontend Engineer', company: 'HexWorld', description: GENERATED };
    const first = queue(role, 402);
    const second = queue(role, 400);
    forget(first.id, second.id);

    expect(backfillGhosts()).toEqual({ assessed: 2, ghosts: 1 });
    expect(getJob(second.id)?.ghost).toEqual({
      verdict: 'ghost',
      signals: [
        { id: 'template' },
        {
          id: 'sibling',
          detail: `#${first.id} Frontend Engineer`,
          jobs: [{ id: first.id, title: 'Frontend Engineer' }],
        },
      ],
    });
  });
});
