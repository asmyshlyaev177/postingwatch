import { describe, it, expect } from 'vitest';
import { unwrapApplyForm } from '#src/handlers/apply-form.js';

const WORKDAY_POSTING =
  'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Frontend-Engineer_R-1234';

describe('unwrapApplyForm', () => {
  it.each([
    // The trailing slash stays as listed: Workable's postings carry one, the others never do.
    [
      'https://apply.workable.com/acme/j/ABC123/apply/',
      'https://apply.workable.com/acme/j/ABC123/',
    ],
    [
      'https://jobs.lever.co/acme/0f8e2a51-5c1d-4d7e-9b62-3a4f1c2d9e70/apply',
      'https://jobs.lever.co/acme/0f8e2a51-5c1d-4d7e-9b62-3a4f1c2d9e70',
    ],
    [
      'https://jobs.ashbyhq.com/acme/0f8e2a51-5c1d-4d7e-9b62-3a4f1c2d9e70/application?utm_source=board',
      'https://jobs.ashbyhq.com/acme/0f8e2a51-5c1d-4d7e-9b62-3a4f1c2d9e70',
    ],
    [
      'https://acme.breezy.hr/p/0a1b2c3d4e5f-frontend-engineer/apply',
      'https://acme.breezy.hr/p/0a1b2c3d4e5f-frontend-engineer',
    ],
    [`${WORKDAY_POSTING}/apply?source=LinkedIn`, WORKDAY_POSTING],
    [
      'https://acme.recruitee.com/o/frontend-engineer/c/new',
      'https://acme.recruitee.com/o/frontend-engineer',
    ],
    [
      'https://careers-acme.icims.com/jobs/1234/frontend-engineer/job/login?mobile=false',
      'https://careers-acme.icims.com/jobs/1234/frontend-engineer/job',
    ],
  ])('reads %s as its posting', (form, posting) => {
    expect(unwrapApplyForm(form)).toBe(posting);
  });

  it.each(['applyManually', 'useMyLastApplication', 'autofillWithResume'])(
    'reads Workday’s %s step as its posting',
    (step) => {
      expect(unwrapApplyForm(`${WORKDAY_POSTING}/apply/${step}?id=5e6f`)).toBe(WORKDAY_POSTING);
    },
  );

  it('leaves a posting as it is, apply in its slug or under an /apply/ prefix included', () => {
    for (const url of [
      'https://apply.workable.com/acme/j/ABC123/',
      'https://example.com/jobs/apply-engineer-1234',
      'https://acme.wd1.myworkdayjobs.com/External/job/Remote/Manager--Insights-Application_R-1538',
      // JazzHR serves the posting itself under /apply/<id>/<slug>.
      'https://acme.applytojob.com/apply/AbCd1234/Frontend-Engineer',
      'https://careers-acme.icims.com/jobs/1234/frontend-engineer/job',
    ]) {
      expect(unwrapApplyForm(url), url).toBe(url);
    }
  });

  it('unwraps only while two path segments survive, so a board root stays a board root', () => {
    expect(unwrapApplyForm('https://example.com/jobs/1234/apply')).toBe(
      'https://example.com/jobs/1234',
    );
    for (const url of ['https://example.com/jobs/apply', 'https://acme.applytojob.com/apply/']) {
      expect(unwrapApplyForm(url), url).toBe(url);
    }
  });

  it('leaves a login page alone unless it is the gate of a /job page', () => {
    const url = 'https://example.com/en/account/login';
    expect(unwrapApplyForm(url)).toBe(url);
  });

  it('returns a malformed URL as it is rather than throwing', () => {
    expect(unwrapApplyForm('not a url/apply/')).toBe('not a url/apply/');
  });
});
