import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { reedHandler } from '#src/handlers/reed.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 and scrubbed, so names and ids are mocks. The list is the served search
// page (24 cards, scripts removed); the postings are what fetchPageHttp hands the parsers.
const SEARCH =
  'https://www.reed.co.uk/jobs/full-stack-developer-jobs?dateCreatedOffSet=lastthreedays&workingOption=remote';
const POSTING = 'https://www.reed.co.uk/jobs/full-stack-developer-net-react/28051892';

// The posting's own metadata row, as the header renders it.
const metadataRow = (badge: string) =>
  `<ul data-qa="job-metadata"><li data-qa="job-metadata-location">London</li>` +
  `<li>Permanent, full-time</li><li><svg><use xlink:href="#svg-x"></use></svg>${badge}</li></ul>`;

describe('the reed.co.uk registry entry', () => {
  it('takes the search and the postings', () => {
    expect(getHandler(SEARCH)).toBe(reedHandler);
    expect(getHandler(POSTING)).toBe(reedHandler);
    expect(getHandler('https://reed.co.uk/jobs/front-end-developer/12345678')).toBe(reedHandler);
  });

  it('leaves other sites naming it to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.reed.co.uk/jobs/x/12345678',
      'https://www.breed.co.uk/jobs/x/12345678',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('reedHandler.parseListPageLinks', () => {
  const parse = (html: string) => reedHandler.parseListPageLinks!(html, SEARCH);

  it("reads the page's 24 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('reed-list.html'));
    expect(links).toHaveLength(24);
    expect(links[0]).toBe(POSTING);
    expect(links.at(-1)).toBe(
      'https://www.reed.co.uk/jobs/fully-remote-project-for-software-engineers-coding-experts-to-grade-and-improve-ai-efficiency/62022180',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.reed\.co\.uk\/jobs\/[^/?]+\/\d+$/);
    }
  });

  it('drops the search tracking and lists a posting once', () => {
    const html = [
      '/jobs/front-end-developer/12345678?source=searchResults&sid=abc&filter=%2Fjobs%2Fx',
      'https://www.reed.co.uk/jobs/front-end-developer/12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual(['https://www.reed.co.uk/jobs/front-end-developer/12345678']);
  });

  it('skips poster profiles, related searches and other hosts', () => {
    const html = [
      '/jobs/cedar-kestrel-ltd/p72953?sid=abc',
      '/jobs/cedar-kestrel-23260959/t24879',
      '/jobs/react-developer-jobs?sid=abc',
      '/jobs/frontend-developer-jobs-in-london?keywords=frontend',
      '/company-profile/cedar-kestrel-72466',
      'https://www.example.com/jobs/front-end-developer/12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html)).toEqual([]);
  });
});

describe('reedHandler.parseDetailPage', () => {
  const html = fixture('reed-detail.html');

  it('reads title, company, date and the whole description off the JSON-LD', () => {
    const parsed = reedHandler.parseDetailPage!(html);
    expect(parsed.title).toBe('Full Stack Developer (.NET React)');
    expect(parsed.company).toBe('Hazel Canyon');
    expect(parsed.date).toBe('2026-10-23T08:49:02.987Z');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^6 month contract, fully remote/);
    expect(text).toMatch(/Experience working in agile product-led teams$/);
  });

  it('leaves the similar jobs out of the description', () => {
    expect(html).toContain('Similar Jobs');
    expect(reedHandler.parseDetailPage!(html).description).not.toContain('Similar Jobs');
  });
});

describe('reedHandler.parseWorkTypes', () => {
  const parse = (page: string) => reedHandler.parseWorkTypes!(page);

  it("reads the posting's working-option badge", () => {
    expect(parse(fixture('reed-detail.html'))).toEqual(['remote']);
    expect(parse(fixture('reed-detail-hybrid.html'))).toEqual(['hybrid']);
    expect(parse(metadataRow('On-site'))).toEqual(['on-site']);
  });

  it('reads a posting stating no working option as unknown', () => {
    expect(parse(metadataRow(''))).toEqual([]);
    const page = fixture('reed-detail-hybrid.html').replace('</svg>Hybrid</li>', '</svg></li>');
    expect(parse(page)).toEqual([]);
  });

  it('reads only the badge, never a place or a title that says remote', () => {
    const page =
      `<h1>Senior Java Backend Developer Fully Remote</h1>` +
      `<ul data-qa="job-metadata"><li data-qa="job-metadata-location">Remote</li></ul>`;
    expect(parse(page)).toEqual([]);
  });
});

describe('reedHandler.parseLocation', () => {
  it('reads the JSON-LD address of a posting that is not remote', () => {
    expect(reedHandler.parseLocation!(fixture('reed-detail-hybrid.html'))).toBe(
      'London, South East England, GB',
    );
  });
});

describe('reedHandler.shouldSkipDetail', () => {
  // The 410 page's heading, as fetchPageHttp hands it over (2026-10-24).
  const expired =
    '<main class="error_error__main"><section><h1 class="error_error__title">This job has expired</h1>' +
    '<p>Head back to our homepage to continue your job search.</p></section></main>';

  it('skips an expired posting', () => {
    expect(reedHandler.shouldSkipDetail!(expired)).toBe('closed');
  });

  it('keeps a live posting, whatever its description says', () => {
    const live = fixture('reed-detail.html');
    expect(reedHandler.shouldSkipDetail!(live)).toBeNull();
    const mentions = live.replace('6 month contract, fully remote', 'This job has expired');
    expect(mentions).toContain('This job has expired');
    expect(reedHandler.shouldSkipDetail!(mentions)).toBeNull();
  });
});

describe('reedHandler.parseLocation', () => {
  it('reports the hiring country for a remote posting and the place for the rest', () => {
    // The JSON-LD address of a remote posting is the employer's seat, not where it hires.
    expect(reedHandler.parseLocation!(fixture('reed-detail.html'))).toBe('GB');
    expect(reedHandler.parseLocation!(fixture('reed-detail-hybrid.html'))).toBe(
      'London, South East England, GB',
    );
  });
});
