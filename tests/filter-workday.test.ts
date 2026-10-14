import { describe, it, expect } from 'vitest';
import { settings } from '@postingwatch/core/settings-schema';
import { classifyPosting, formatJobSites } from '../scripts/filter-workday.js';

describe('formatJobSites', () => {
  it('writes a board a line, which Settings → Job sites takes as it is', () => {
    const text = formatJobSites([
      { host: 'acme.wd5.myworkdayjobs.com', site: 'Careers' },
      { host: 'globex.wd1.myworkdayjobs.com', site: 'External' },
    ]);

    expect(text).toBe(
      'https://acme.wd5.myworkdayjobs.com/Careers\nhttps://globex.wd1.myworkdayjobs.com/External',
    );
    expect(settings.shape.jobSites.safeParse(text).success).toBe(true);
  });
});

const posting = (jobDescription: string, extra: Record<string, unknown> = {}) =>
  classifyPosting(
    {
      title: 'Frontend Engineer',
      location: 'US, CA, Santa Clara',
      additionalLocations: [],
      country: { descriptor: 'United States of America' },
      jobDescription,
      ...extra,
    },
    'https://example.wd5.myworkdayjobs.com/en-US/Site/job/X',
  );

describe('classifyPosting', () => {
  it('reads remote out of the location strings, not the prose', () => {
    expect(posting('Build things.').remote).toBe(false);
    expect(posting('Build things.', { location: 'US, TX, Remote' }).remote).toBe(true);
    expect(
      posting('Build things.', { additionalLocations: ['Ireland, Galway - Work From Home'] })
        .remote,
    ).toBe(true);
  });

  it('separates "the role is remote" from "the location is unbounded"', () => {
    const fully = posting('<p>This is a fully remote role.</p>');
    expect(fully.remote).toBe(true);
    expect(fully.worldwide).toBe(false);

    const anywhere = posting('<p>You can work from anywhere in the world.</p>');
    expect(anywhere.remote).toBe(true);
    expect(anywhere.worldwide).toBe(true);
  });

  it('does not read a distributed team as an unbounded location', () => {
    // The only thing keeping a Bengaluru-and-Madrid tenant in the first results.
    const p = posting('Cultivate relationships with globally distributed teams.');
    expect(p.worldwide).toBe(false);
    expect(p.remote).toBe(false);
  });

  it('flags a clearance requirement, which gates relocation on citizenship', () => {
    const p = posting(
      'RELOCATION ASSISTANCE: Relocation assistance may be available. CLEARANCE REQUIRED FOR START: Yes. CLEARANCE TYPE: Top Secret.',
    );
    expect(p.relocation).toBe(true);
    expect(p.clearance).toBe(true);
  });

  it('detects relocation and sponsorship offers, with the sentence as evidence', () => {
    const p = posting(
      '<div>We offer relocation assistance for this role.</div><div>Visa sponsorship is available.</div>',
    );
    expect(p.relocation).toBe(true);
    expect(p.sponsorship).toBe(true);
    expect(p.evidence).toContain('We offer relocation assistance for this role.');
  });

  it('does not count a denied offer as an offer', () => {
    expect(posting('No relocation assistance is provided.').relocation).toBe(false);
    expect(posting('This role is not eligible for visa sponsorship.').sponsorship).toBe(false);
    expect(posting('We are unable to offer work permit support.').sponsorship).toBe(false);
  });

  it('reads a denial that trails the claim, which is how Workday tenants write it', () => {
    // All three shipped as "relocation offered" in the first full scan.
    expect(posting('Additional Information Relocation Assistance Provided: No').relocation).toBe(
      false,
    );
    expect(posting('Relocation Assistance: N/A By applying to this position...').relocation).toBe(
      false,
    );
    expect(posting('Relocation support is not offered.').relocation).toBe(false);
  });

  it('does not read a right-to-work requirement as a sponsorship offer', () => {
    // Kept Accenture in the second scan; the claim is the opposite of an offer.
    expect(
      posting('Legal: Must own a valid work permit or EU/Schengen Nationality to work in Portugal.')
        .sponsorship,
    ).toBe(false);
    expect(posting('Applicants must have existing right to work in the UK.').sponsorship).toBe(
      false,
    );
    expect(posting('We will support your work permit application.').sponsorship).toBe(true);
    expect(posting('Sponsorship available: Yes').sponsorship).toBe(true);
    expect(posting('Sponsorship available: No').sponsorship).toBe(false);
  });

  it('does not let a denial elsewhere in the sentence cancel a real offer', () => {
    const p = posting('Relocation assistance is available, but no visa sponsorship is offered.');
    expect(p.relocation).toBe(true);
    expect(p.sponsorship).toBe(false);
  });

  it('rejects a workation perk posing as an unbounded location', () => {
    // Four of the five "worldwide" tenants in the first full scan were this.
    const cases = [
      'Work abroad flexibly: Work from anywhere within the EU for up to 20 days within a twelve-month period.',
      'Flexible work arrangements, including work from anywhere for up to 8 weeks per year.',
      'Workation: work from anywhere in the EU.',
      'Workiva supports employees working remotely from any location within their country of employment.',
    ];
    for (const text of cases) expect(posting(text).worldwide, text).toBe(false);
    expect(posting('This role may be performed from anywhere in the world.').worldwide).toBe(true);
  });

  it('scores each sentence separately, so a denial nearby cannot mask an offer', () => {
    const p = posting(
      'There is no relocation package. Visa sponsorship is available for this role.',
    );
    expect(p.relocation).toBe(false);
    expect(p.sponsorship).toBe(true);
  });

  it('ignores a bare mention that promises nothing', () => {
    expect(posting('Candidates often ask about relocation.').relocation).toBe(false);
  });

  it('survives a posting with no description or country', () => {
    const p = classifyPosting({ title: 'Engineer', location: 'Remote' }, 'https://x/job/1');
    expect(p).toMatchObject({ remote: true, relocation: false, countries: [] });
  });
});
