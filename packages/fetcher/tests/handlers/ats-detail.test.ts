import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { leverHandler } from '#src/handlers/lever.js';
import { ashbyHandler } from '#src/handlers/ashby.js';
import { smartrecruitersHandler } from '#src/handlers/smartrecruiters.js';
import { recruiteeHandler } from '#src/handlers/recruitee.js';
import { jobviteHandler } from '#src/handlers/jobvite.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

describe('leverHandler.parseDetailPage (JSON-LD in <body>)', () => {
  const m = leverHandler.parseDetailPage!(
    fixture('lever-detail.html'),
    'https://jobs.lever.co/hazel-marsh/0af577f3-813d-4763-9733-c6aaeb5211e7',
  );
  it('reads title/company/date/description', () => {
    expect(m.title).toBe('Frontend Developer (React)');
    expect(m.company).toBe('Hazel Marsh');
    expect(m.date).toBe('2026-06-23');
    expect(m.description!.length).toBeGreaterThan(500);
  });
});

describe('ashbyHandler.parseDetailPage (JSON-LD in <head>)', () => {
  const html = fixture('ashby-detail.html');
  const m = ashbyHandler.parseDetailPage!(html);
  it('reads title/company/date/description', () => {
    expect(m.title).toBe('Software Engineer, Product (Frontend-leaning)');
    expect(m.company).toBe('Pine Otter');
    expect(m.date).toBe('2026-07-01');
    expect(m.description!.length).toBeGreaterThan(500);
  });
  it('parses a location', () => {
    expect(ashbyHandler.parseLocation!(html)).toContain('United States');
  });
});

describe('ashbyHandler.parseWorkTypes (the rendered "Location Type" row)', () => {
  // The left pane as Ashby's app renders it: hashed classes around one stable hook.
  const pane = (locationType: string) =>
    '<div class="_left_5yu8i_421 ashby-job-posting-left-pane">' +
    '<div class="_section_f7cvd_36"><h2 class="_heading_f7cvd_52">Location</h2><p>Dublin</p></div>' +
    `<div class="_section_f7cvd_36"><h2 class="_heading_f7cvd_52">Location Type</h2><p>${locationType}</p></div>` +
    '</div>';

  it.each([
    ['On-site', 'on-site'],
    ['Hybrid', 'hybrid'],
    ['Remote', 'remote'],
  ])('reads %s', (label, workType) => {
    expect(ashbyHandler.parseWorkTypes!(pane(label))).toEqual([workType]);
  });

  it('is unknown without the pane, though the JSON-LD reads TELECOMMUTE', () => {
    expect(ashbyHandler.parseWorkTypes!(fixture('ashby-detail.html'))).toEqual([]);
  });
});

describe('smartrecruitersHandler.parseDetailPage (Microdata)', () => {
  const html = fixture('smartrecruiters-detail.html');
  const m = smartrecruitersHandler.parseDetailPage!(html);
  it('reads title/company/date/description from itemprop nodes', () => {
    expect(m.title).toBe('Front End Developer (React & Next)');
    expect(m.company).toBe('Basalt Walrus');
    expect(m.date).toMatch(/^2026-07-01/);
    expect(m.description!.length).toBeGreaterThan(500);
  });
  it('parses the formattedAddress location', () => {
    expect(smartrecruitersHandler.parseLocation!(html)).toBe('Valencia, Valencia, Spain');
  });
  it('reads the workplaceType attribute beside it', () => {
    expect(smartrecruitersHandler.parseWorkTypes!(html)).toEqual(['hybrid']);
    expect(
      smartrecruitersHandler.parseWorkTypes!(
        '<spl-job-location formattedaddress="London, United Kingdom" workplacetype="on_site"></spl-job-location>',
      ),
    ).toEqual(['on-site']);
    expect(smartrecruitersHandler.parseWorkTypes!('<spl-job-location></spl-job-location>')).toEqual(
      [],
    );
  });
});

describe('recruiteeHandler.parseDetailPage (JSON-LD in <head>)', () => {
  const html = fixture('recruitee-detail.html');
  const m = recruiteeHandler.parseDetailPage!(html);
  it('reads title/company/date/description', () => {
    expect(m.title).toBe('Senior React Native & React Engineer LATAM');
    expect(m.company).toBe('Cinder Atlas');
    expect(m.date).toBe('2026-06-29');
    expect(m.description!.length).toBeGreaterThan(500);
  });
  it('parses a location', () => {
    expect(recruiteeHandler.parseLocation!(html)).toContain('Brazil');
  });
  // The arrangement chip leads the list under the title; the place chips after
  // it may start with "Remote, " too, so only a whole chip counts.
  it('reads the arrangement chip under the title', () => {
    expect(recruiteeHandler.parseWorkTypes!(html)).toEqual(['remote']);
    const chips = (first: string) =>
      `<h1>Mixed-Methods Researcher</h1><ul><li><span></span><span>${first}</span></li>` +
      '<li><span>Philadelphia, Pennsylvania, United States</span></li></ul>';
    expect(recruiteeHandler.parseWorkTypes!(chips('Hybrid'))).toEqual(['hybrid']);
    expect(recruiteeHandler.parseWorkTypes!(chips('On-site'))).toEqual(['on-site']);
    expect(recruiteeHandler.parseWorkTypes!(chips('Apeldoorn, GE, NL'))).toEqual([]);
  });

  it('reads every arrangement chip under the title', () => {
    const page =
      '<h1>Frontend Engineer</h1><ul><li>Remote</li><li>Hybrid</li><li>Full-time</li></ul>';
    expect(recruiteeHandler.parseWorkTypes!(page)).toEqual(['remote', 'hybrid']);
  });
});

describe('leverHandler work type and place (the posting headline categories)', () => {
  const headline = (place: string, workplace?: string) =>
    '<div class="posting-headline"><h2>Lead Engineer</h2><div class="posting-categories">' +
    `<div class="sort-by-time posting-category medium-category-label width-full capitalize-labels location">${place}</div>` +
    '<div class="sort-by-team posting-category medium-category-label capitalize-labels department">Engineering /</div>' +
    '<div class="sort-by-commitment posting-category medium-category-label capitalize-labels commitment">Full-time /</div>' +
    (workplace
      ? `<div class="sort-by-time posting-category medium-category-label capitalize-labels workplaceTypes">${workplace}</div>`
      : '') +
    '</div></div>';

  it.each([
    ['Hybrid', 'hybrid'],
    ['Remote', 'remote'],
    ['On-site', 'on-site'],
  ])('reads %s', (label, workType) => {
    expect(leverHandler.parseWorkTypes!(headline('Hyderabad', label))).toEqual([workType]);
  });

  it('is unknown when the posting names no arrangement', () => {
    expect(leverHandler.parseWorkTypes!(headline('Bangalore, Karnataka, India'))).toEqual([]);
  });

  it('reads the place, but not the "All" some postings show there', () => {
    expect(leverHandler.parseLocation!(headline('Bangalore, Karnataka, India', 'Hybrid'))).toBe(
      'Bangalore, Karnataka, India',
    );
    const html = fixture('lever-detail.html');
    expect(leverHandler.parseLocation!(html)).toBeNull();
    expect(leverHandler.parseWorkTypes!(html)).toEqual(['remote']);
  });
});

describe('jobviteHandler.parseDetailPage (JSON-LD in <body>)', () => {
  const m = jobviteHandler.parseDetailPage!(
    fixture('jobvite-detail.html'),
    'https://jobs.jobvite.com/zinc-falcon/job/q61kPdtG',
  );
  it('reads title/date/description and recovers company from the URL', () => {
    expect(m.title).toBe('Sr Software Engineer - Frontend');
    expect(m.company).toBe('zinc-falcon');
    expect(m.date).toBe('2026-06-22');
    expect(m.description!.length).toBeGreaterThan(500);
  });
});

describe('jobviteHandler place and work type (the meta line under the title)', () => {
  const meta = (category: string, place: string) =>
    `<p class="jv-job-detail-meta"> ${category}<span class="jv-inline-separator"></span> ${place} </p>`;

  it('reads the place after the category', () => {
    expect(jobviteHandler.parseLocation!(fixture('jobvite-detail.html'))).toBe('Poznań, Poland');
    expect(jobviteHandler.parseLocation!(meta('Modern Javascript FS', 'Bangalore, India'))).toBe(
      'Bangalore, India',
    );
  });

  it('takes the work type from the words in the place, as the employer typed it', () => {
    expect(jobviteHandler.parseWorkTypes!(meta('Technology', 'Remote'))).toEqual(['remote']);
    expect(jobviteHandler.parseWorkTypes!(meta('Java', 'Kosice, Slovakia'))).toEqual([]);
  });
});
