import { describe, it, expect, beforeEach } from 'vitest';
import * as fmt from '#src/log-formats.js';

const URL = 'https://example.com/jobs/123';

interface Captured {
  event: string;
  fields: Record<string, unknown>;
  msg: string;
  level?: string;
}

let captured: Captured[] = [];

beforeEach(() => {
  captured = [];
  fmt.setLogEvent((event, fields, msg, level) => captured.push({ event, fields, msg, level }));
});

const only = (): Captured => {
  expect(captured).toHaveLength(1);
  return captured[0];
};

describe('event records', () => {
  it('names the record after the exported event', () => {
    fmt.schedulerRunStarted.log({ runId: 'run-42', startTime: '2026-05-24T10:00:00.000Z' });
    expect(only()).toMatchObject({
      event: 'schedulerRunStarted',
      fields: { runId: 'run-42', startTime: '2026-05-24T10:00:00.000Z' },
    });
  });

  it('carries numeric fields as numbers, not parsed-back strings', () => {
    fmt.schedulerDone.log({ durationSecs: 12.5 });
    expect(only().fields).toEqual({ durationSecs: 12.5 });
  });

  it('logs site errors at warn', () => {
    fmt.schedulerSiteError.log({ siteName: 'linkedin', error: 'timeout after 30s' });
    expect(only()).toMatchObject({
      event: 'schedulerSiteError',
      fields: { siteName: 'linkedin', error: 'timeout after 30s' },
      level: 'warn',
    });
  });

  it('keeps optional fields absent rather than empty', () => {
    fmt.scraperClassifying.log({ url: URL, title: 'Senior Engineer' });
    expect(only().fields).toEqual({ url: URL, title: 'Senior Engineer' });
  });

  it('preserves values that used to break the message regexes', () => {
    // Quotes, " — ", " | " and brackets all previously had to survive a regex
    // round-trip; as fields they are just strings.
    const title = 'Engineer — "Growth" | Team [remote]';
    fmt.scraperDropStopWord.log({ url: URL, stopWord: 'manager', title });
    expect(only().fields).toMatchObject({ title, stopWord: 'manager' });
  });
});

describe('scraperLinksDebug', () => {
  const A = 'https://example.com/jobs/1';
  const B = 'https://example.com/jobs/2';

  it('reports a batch where every link was already processed', () => {
    // The streaming path hits this constantly — no candidates, all seen.
    fmt.scraperLinksDebug.log({
      jobLinks: [A, B],
      toFetch: [],
      unseenLinks: [],
      allLinks: [],
      seenKeyMap: new Map([[A, 'url']]),
    });
    expect(only().fields).toMatchObject({
      candidates: [],
      seen: [{ url: A, source: 'url' }, { url: B }],
      overLimit: [],
      rejected: [],
    });
  });

  it('splits candidates from over-limit links', () => {
    fmt.scraperLinksDebug.log({
      jobLinks: [A, B],
      toFetch: [A],
      unseenLinks: [A, B],
      allLinks: [A, B],
      seenKeyMap: new Map(),
    });
    expect(only().fields).toMatchObject({ candidates: [A], seen: [], overLimit: [B] });
  });

  it('stays silent when there is nothing to report', () => {
    fmt.scraperLinksDebug.log({
      jobLinks: [],
      toFetch: [],
      unseenLinks: [],
      allLinks: [],
      seenKeyMap: new Map(),
    });
    expect(captured).toHaveLength(0);
  });
});

describe('drop events', () => {
  it('attaches a static reason', () => {
    fmt.scraperDropIsJobFalse.log({ url: URL });
    expect(only()).toMatchObject({
      event: 'scraperDropIsJobFalse',
      fields: { url: URL, reason: 'isJob=false' },
    });
  });

  it('attaches a computed reason alongside its components', () => {
    fmt.scraperDropAge.log({ maxDays: 14, url: URL, posted: '2026-05-01', daysAgo: 23 });
    expect(only().fields).toEqual({
      url: URL,
      reason: 'age>14d',
      maxDays: 14,
      posted: '2026-05-01',
      daysAgo: 23,
    });
  });

  it('keeps simhash distance numeric', () => {
    const matchedUrl = 'https://example.com/jobs/999';
    fmt.scraperDropSimhashDup.log({ url: URL, matchedUrl, distance: 3 });
    expect(only().fields).toEqual({
      url: URL,
      reason: 'simhash-dup dist=3',
      matchedUrl,
      distance: 3,
    });
  });

  // A read-time label: GHOST_AS_DROPPED shows a likely ghost as this drop.
  it('names a ghost drop after its signals', () => {
    expect(fmt.scraperDropGhost.reason({ url: URL, signals: ['stale', 'template'] })).toBe(
      'ghost=stale,template',
    );
  });

  it('tells the drops made from the listing alone from those the text or the model decide', () => {
    const url = URL;
    const freeCheck = [
      fmt.scraperDropBotChallenge.reason({ url }),
      fmt.scraperDropBotBlock.reason({ url }),
      fmt.scraperDropEmptyPage.reason({ url }),
      fmt.scraperDropNoKeywords.reason({ url, title: 't', found: [], min: 1 }),
      fmt.scraperDropNoKeywords.reason({ url, title: 't', found: ['react'], min: 2 }),
      fmt.scraperDropWorkTypeMismatch.reason({ url }),
      fmt.scraperDropExcludedLocation.reason({ url, location: 'Pune' }),
      fmt.scraperDropNotAllowedLocation.reason({ url, location: 'Dubai' }),
      fmt.scraperDropHandlerFilter.reason({ url, filter: '>200 applicants' }),
      fmt.scraperDropBlacklistedCompany.reason({ url, company: 'Repost Agency', title: 't' }),
    ];
    const later = [
      fmt.scraperDropSimhashDup.reason({ url, matchedUrl: url, distance: 3 }),
      fmt.scraperDropStopWord.reason({ url, stopWord: 'Java', title: 't' }),
      fmt.scraperDropLang.reason({ url, langSource: 'description', lang: 'de' }),
      fmt.scraperDropLang.reason({ url, langSource: 'required' }),
      fmt.scraperDropIsJobFalse.reason({ url }),
      fmt.scraperDropAge.reason({ url, maxDays: 3, posted: '', daysAgo: 9 }),
      fmt.scraperDropIsRemoteFalse.reason({ url }),
      fmt.scraperDropIsRelevantFalse.reason({ url }),
      fmt.scraperDropUsEligibility.reason({ url }),
      fmt.scraperDropBelowSalary.reason({ url }),
    ];
    expect(freeCheck.filter((r) => !fmt.isFreeCheckReason(r))).toEqual([]);
    expect(later.filter((r) => fmt.isFreeCheckReason(r))).toEqual([]);
    expect(fmt.isFreeCheckReason(null)).toBe(false);
  });

  it('registers every drop event in DROP_EVENTS', () => {
    const drops = Object.entries(fmt)
      .filter(([name]) => name.startsWith('scraperDrop'))
      .map(([, v]) => (v as { event: string }).event);
    expect(drops.length).toBeGreaterThan(0);
    for (const event of drops) expect(fmt.DROP_EVENTS.has(event)).toBe(true);
  });
});

describe('format()', () => {
  it('renders the console message', () => {
    fmt.scraperDropNoKeywords.log({ url: URL, title: 'Sales Manager', found: [], min: 1 });
    expect(only().msg).toBe(`[scraper]   drop[no-keywords] ${URL} — title="Sales Manager"`);
  });

  it('names what it found when a page holds too few keywords', () => {
    fmt.scraperDropNoKeywords.log({
      url: URL,
      title: 'Backend Engineer',
      found: ['react'],
      min: 2,
    });
    expect(only().msg).toBe(
      `[scraper]   drop[keywords=1/2] ${URL} — title="Backend Engineer" found=react`,
    );
  });

  it('omits the detail suffix when there is none', () => {
    fmt.scraperDropHandlerFilter.log({ url: URL, filter: '142 applicants' });
    expect(only().msg).toBe(`[scraper]   drop[filter=142 applicants] ${URL}`);
  });

  // The badge groups by `reason`, so the handler's trigger has to reach it.
  it('carries the handler filter reason as the drop reason', () => {
    fmt.scraperDropHandlerFilter.log({ url: URL, filter: 'expired' });
    expect(only().fields.reason).toBe('filter=expired');
  });

  it('names the detected language', () => {
    fmt.scraperDropLang.log({ url: URL, langSource: 'description', lang: 'th' });
    expect(only().fields.reason).toBe('lang=description=TH');
  });

  // The LLM's language-requirement verdict names no language.
  it('omits the language when none was detected', () => {
    fmt.scraperDropLang.log({ url: URL, langSource: 'required' });
    expect(only().fields.reason).toBe('lang=required');
  });
});
