import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { icimsHandler, icimsPostingPage } from '#src/handlers/icims.js';
import { getHandler } from '#src/handlers/index.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const onsite = fixture('icims-detail.html');
const remote = fixture('icims-detail-remote.html');

const ld = (posting: Record<string, unknown>) =>
  `<html><head><script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting',
    title: 'Engineer',
    ...posting,
  })}</script></head><body></body></html>`;

const header = (fields: Array<[string, string]>) =>
  `<dl class="iCIMS_JobHeaderGroup">${fields
    .map(
      ([label, value]) =>
        `<div class="iCIMS_JobHeaderTag"><dt class="iCIMS_JobHeaderField">${label}</dt><dd class="iCIMS_JobHeaderData"><span>${value}</span></dd></div>`,
    )
    .join('')}</dl>`;

describe('icimsHandler registration', () => {
  it('owns every tenant host, whatever the path', () => {
    expect(getHandler('https://careers-acme.icims.com/jobs/8996/engineer/job')).toBe(icimsHandler);
    expect(getHandler('https://jobs-acme.icims.com/jobs/8996/job?in_iframe=1')).toBe(icimsHandler);
    expect(getHandler('https://careers-acme.icims.com/jobs/search?ss=1')).toBe(icimsHandler);
  });
});

describe('icimsPostingPage', () => {
  it('maps a job link, with or without slug and embed parameters, to the iframe document', () => {
    const document = 'https://careers-acme.icims.com/jobs/8996/job?in_iframe=1';
    expect(icimsPostingPage('https://careers-acme.icims.com/jobs/8996/engineer/job')).toBe(
      document,
    );
    expect(
      icimsPostingPage(
        'https://careers-acme.icims.com/jobs/8996/8996/job?mobile=false&width=753&height=500',
      ),
    ).toBe(document);
    expect(icimsPostingPage(document)).toBe(document);
  });

  it('leaves listing pages, other hosts and non-URLs alone', () => {
    for (const url of [
      'https://careers-acme.icims.com/jobs/search?ss=1',
      'https://careers-acme.icims.com/jobs/intro',
      'https://jobs.lever.co/acme/jobs/8996/job',
      'not a url',
    ])
      expect(icimsPostingPage(url)).toBe(url);
  });
});

describe('icimsHandler.parseDetailPage', () => {
  const meta = icimsHandler.parseDetailPage!(onsite);

  it('reads title, company and date from the JSON-LD JobPosting', () => {
    expect(meta.title).toBe('Enablement Manager');
    expect(meta.company).toBe('Coral Heron SA');
    expect(Number.isNaN(new Date(meta.date!).getTime())).toBe(false);
  });

  it('reads every section of the posting', () => {
    expect(meta.description).toContain('Responsibilities');
    expect(meta.description).toContain('Qualifications');
    expect(meta.description!.length).toBeGreaterThan(2000);
  });

  it('takes the company from the header when the JSON-LD prints UNAVAILABLE for it', () => {
    const blank = ld({ hiringOrganization: { name: 'UNAVAILABLE' } });
    expect(icimsHandler.parseDetailPage!(blank).company).toBeUndefined();
    const named = blank.replace('<body>', `<body>${header([['Hiring Company', 'Acme, Inc.']])}`);
    expect(icimsHandler.parseDetailPage!(named).company).toBe('Acme, Inc.');
  });

  it('falls back to the rendered sections when the JSON-LD has no description', () => {
    const html = `${ld({ description: undefined })}<div class="iCIMS_InfoMsg_Job"><p>${'Build dashboards in React. '.repeat(10)}</p></div><div class="iCIMS_InfoMsg_Job"><p>${'Five years with TypeScript. '.repeat(10)}</p></div>`;
    const description = icimsHandler.parseDetailPage!(html).description;
    expect(description).toContain('Build dashboards in React');
    expect(description).toContain('Five years with TypeScript');
  });
});

describe('icimsHandler.shouldSkipDetail', () => {
  it('keeps a document carrying a JobPosting', () => {
    expect(icimsHandler.shouldSkipDetail!(onsite)).toBeNull();
    expect(icimsHandler.shouldSkipDetail!(remote)).toBeNull();
  });

  it('skips the listing page a closed posting answers with', () => {
    expect(
      icimsHandler.shouldSkipDetail!('<html><body><h1>Job Listings at Acme</h1></body></html>'),
    ).toBe('closed');
  });
});

describe('icimsHandler.parseLocation', () => {
  it('joins the JSON-LD address when it names a place', () => {
    expect(icimsHandler.parseLocation!(onsite)).toBe('Scottsdale, AZ, US');
  });

  it('falls back to the header field when the address is blank but for the country', () => {
    expect(icimsHandler.parseLocation!(remote)).toBe('US-Telework-Telework');
  });

  it('reads a bare country from a header value ending in the separator', () => {
    const html = ld({
      jobLocation: [{ address: { addressLocality: 'UNAVAILABLE', addressCountry: 'US' } }],
    }).replace('<body>', `<body>${header([['Location : Location', 'US-']])}`);
    expect(icimsHandler.parseLocation!(html)).toBe('US');
  });

  it('is unknown for a document with no address and no location field', () => {
    expect(icimsHandler.parseLocation!(ld({}))).toBeNull();
  });
});

describe('icimsHandler.parseWorkTypes', () => {
  it('says nothing for an office address with no arrangement stated', () => {
    expect(icimsHandler.parseWorkTypes!(onsite)).toEqual([]);
  });

  it('reads Telework in the header location as remote', () => {
    expect(icimsHandler.parseWorkTypes!(remote)).toEqual(['remote']);
  });

  it('reads Remote typed into the address street or locality', () => {
    expect(
      icimsHandler.parseWorkTypes!(
        ld({
          jobLocation: [
            { address: { streetAddress: 'Remote - US Or Canada', addressLocality: 'Austin' } },
          ],
        }),
      ),
    ).toEqual(['remote']);
    expect(
      icimsHandler.parseWorkTypes!(
        ld({
          jobLocation: [{ address: { streetAddress: 'UNAVAILABLE', addressLocality: 'Remote' } }],
        }),
      ),
    ).toEqual(['remote']);
  });

  it("reads Remote from a header field of the tenant's own naming", () => {
    const html = ld({}).replace('<body>', `<body>${header([['Position Type', 'Remote']])}`);
    expect(icimsHandler.parseWorkTypes!(html)).toEqual(['remote']);
  });

  it('says nothing when the header names both arrangements', () => {
    const html = ld({}).replace(
      '<body>',
      `<body>${header([
        ['Job Locations', 'US-Remote'],
        ['Schedule', 'Hybrid'],
      ])}`,
    );
    expect(icimsHandler.parseWorkTypes!(html)).toEqual([]);
  });
});
