import { describe, it, expect } from 'vitest';
import { isSpecificJobUrl, normalizeJobUrl, withTimeout } from '#src/utils.js';

describe('isSpecificJobUrl', () => {
  it('returns true for Indeed URLs with jk query param', () => {
    expect(isSpecificJobUrl('https://www.indeed.com/viewjob?jk=abc123def456')).toBe(true);
  });

  it('returns false when jk param is shorter than 8 characters', () => {
    expect(isSpecificJobUrl('https://www.indeed.com/viewjob?jk=short')).toBe(false);
  });

  it('returns true for URLs with 4+ consecutive digits in path', () => {
    expect(isSpecificJobUrl('https://boards.greenhouse.io/company/jobs/7925966')).toBe(true);
    expect(isSpecificJobUrl('https://jobs.lever.co/company/1234')).toBe(true);
  });

  it('returns true for UUIDs in path', () => {
    expect(isSpecificJobUrl('https://example.com/jobs/550e8400-e29b-41d4-a716-446655440000')).toBe(
      true,
    );
  });

  it('returns true for alphanumeric slugs containing at least one digit', () => {
    expect(isSpecificJobUrl('https://arc.dev/remote-jobs/omdz9xhz1u')).toBe(true);
    expect(isSpecificJobUrl('https://startup.jobs/senior-react-dev-x1a2b3')).toBe(true);
  });

  it('returns false for root path', () => {
    expect(isSpecificJobUrl('https://example.com/')).toBe(false);
  });

  it('returns false for generic navigation paths with no IDs', () => {
    expect(isSpecificJobUrl('https://example.com/jobs')).toBe(false);
    expect(isSpecificJobUrl('https://example.com/about')).toBe(false);
    expect(isSpecificJobUrl('https://example.com/browse')).toBe(false);
  });

  it('returns false for word-only slugs without any digits', () => {
    expect(isSpecificJobUrl('https://example.com/jobs/senior-react-developer')).toBe(false);
  });

  it('returns false for malformed URLs', () => {
    expect(isSpecificJobUrl('not-a-url')).toBe(false);
    expect(isSpecificJobUrl('mailto:careers1234@example.com')).toBe(false);
    expect(isSpecificJobUrl('tel:+15551234567')).toBe(false);
    expect(isSpecificJobUrl('')).toBe(false);
  });

  it('requires at least 5 chars for alphanumeric slug detection', () => {
    // 4-char alphanumeric with digit — too short for slug detection, no 4+ digit run
    expect(isSpecificJobUrl('https://example.com/jobs/a1b2')).toBe(false);
  });
});

describe('normalizeJobUrl', () => {
  it('rewrites Indeed /rc/clk tracker links to canonical /viewjob', () => {
    const url = 'https://www.indeed.com/rc/clk?jk=abc123def456&fccid=xyz';
    expect(normalizeJobUrl(url)).toBe('https://www.indeed.com/viewjob?jk=abc123def456');
  });

  it('handles indeed subdomain variants (uk, ca, etc.)', () => {
    const url = 'https://uk.indeed.com/rc/clk?jk=abc123def456';
    expect(normalizeJobUrl(url)).toBe('https://uk.indeed.com/viewjob?jk=abc123def456');
  });

  it('leaves Indeed /viewjob URLs unchanged', () => {
    const url = 'https://www.indeed.com/viewjob?jk=abc123def456';
    expect(normalizeJobUrl(url)).toBe(url);
  });

  it('leaves non-Indeed URLs unchanged', () => {
    const url = 'https://jobs.lever.co/company/12345';
    expect(normalizeJobUrl(url)).toBe(url);
  });

  it('leaves Indeed /rc/clk URLs without a jk param unchanged', () => {
    const url = 'https://www.indeed.com/rc/clk?other=value';
    expect(normalizeJobUrl(url)).toBe(url);
  });

  it('leaves malformed URLs unchanged', () => {
    expect(normalizeJobUrl('not-a-url')).toBe('not-a-url');
  });
});

describe('withTimeout', () => {
  it('resolves a fast promise untouched', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 50, 'fast')).resolves.toBe('ok');
  });

  it('rejects with the label once the deadline passes', async () => {
    const never = new Promise<never>(() => {});
    await expect(withTimeout(never, 10, 'stuck renderer')).rejects.toThrow(
      'Timeout after 10ms: stuck renderer',
    );
  });

  it('swallows a late rejection, which would otherwise kill the process', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const late = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('late')), 20),
      );
      await expect(withTimeout(late, 5, 'late loser')).rejects.toThrow('Timeout after 5ms');
      await new Promise((r) => setTimeout(r, 40));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
