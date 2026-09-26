import { describe, it, expect } from 'vitest';
import { jobUrlFromApplyForm } from '#src/handlers/apply-form.js';

describe('jobUrlFromApplyForm', () => {
  it('maps a workable apply form to its posting', () => {
    expect(jobUrlFromApplyForm('https://apply.workable.com/withstevens/j/9055D8B065/apply/')).toBe(
      'https://apply.workable.com/withstevens/j/9055D8B065/',
    );
  });

  it('maps an ashby apply form, dropping the form’s own query', () => {
    expect(
      jobUrlFromApplyForm(
        'https://jobs.ashbyhq.com/eightsleep/4bf1489b-8acd-4cff-bf99-28440f89806e/application?locationId=5a6e3b5e',
      ),
    ).toBe('https://jobs.ashbyhq.com/eightsleep/4bf1489b-8acd-4cff-bf99-28440f89806e/');
  });

  it('accepts the suffix with or without a trailing slash', () => {
    expect(jobUrlFromApplyForm('https://apply.workable.com/acme/j/ABC123/apply')).toBe(
      'https://apply.workable.com/acme/j/ABC123/',
    );
  });

  it('returns null for a posting URL, so nothing is retried', () => {
    for (const url of [
      'https://apply.workable.com/withstevens/j/9055D8B065/',
      'https://job-boards.greenhouse.io/acme/jobs/7925966',
      'https://example.com/jobs/apply-engineer-1234',
    ]) {
      expect(jobUrlFromApplyForm(url), url).toBeNull();
    }
  });

  it('refuses to strip down to a board root', () => {
    expect(jobUrlFromApplyForm('https://example.com/apply/')).toBeNull();
  });

  it('returns null rather than throwing on a malformed URL', () => {
    expect(jobUrlFromApplyForm('not a url/apply/')).toBeNull();
  });
});
