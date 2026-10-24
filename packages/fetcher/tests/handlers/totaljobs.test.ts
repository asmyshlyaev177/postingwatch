import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { markdownToText } from '@postingwatch/core/markdown';
import { getHandler } from '#src/handlers/index.js';
import { totaljobsHandler } from '#src/handlers/totaljobs.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

// Saved 2026-10-24 through a UK exit and scrubbed, so names and ids are mocks. The lists are the
// rendered searches (8 cards each, scripts removed); the postings are what fetchPageHttp hands over.
const TJ_SEARCH = 'https://www.totaljobs.com/jobs/fullstack-developer?postedWithin=3&wfh=1';
const TJ_POSTING =
  'https://www.totaljobs.com/job/senior-full-stack-engineer-integrations/aspen-quarry-job333508974';
const IJ_SEARCH = 'https://www.irishjobs.ie/jobs/full-stack-developer?postedWithin=3&sort=2';
const IJ_POSTING =
  'https://www.irishjobs.ie/job/forward-deployed-software-engineer/granite-bison-job251109737';

const contractRow = (text: string) =>
  `<span data-at="metadata-contract-type"><span data-genesis-element="ICON_CONTAINER"><svg></svg></span>` +
  `<span data-genesis-element="TEXT"><span>${text}</span></span></span>`;

describe('the totaljobs registry entry', () => {
  it('takes the searches and postings of both StepStone hosts', () => {
    for (const url of [
      TJ_SEARCH,
      TJ_POSTING,
      IJ_SEARCH,
      IJ_POSTING,
      'https://totaljobs.com/jobs/x',
    ]) {
      expect(getHandler(url), url).toBe(totaljobsHandler);
    }
  });

  it('leaves other sites naming it to the generic handler', () => {
    for (const url of [
      'https://example.com/redirect?to=https://www.totaljobs.com/job/x/y-job12345678',
      'https://www.nottotaljobs.com/job/x/y-job12345678',
      'https://www.irishjobs.com/job/x/y-job12345678',
    ]) {
      expect(getHandler(url).name, url).toBe('generic');
    }
  });
});

describe('totaljobsHandler.parseListPageLinks', () => {
  const parse = (html: string, pageUrl: string) =>
    totaljobsHandler.parseListPageLinks!(html, pageUrl);

  it("reads totaljobs' 8 result cards in listing order, and none of its other links", () => {
    const links = parse(fixture('totaljobs-list.html'), TJ_SEARCH);
    expect(links).toHaveLength(8);
    expect(links[0]).toBe(
      'https://www.totaljobs.com/job/functional-analyst-full-stack-developer/russet-walrus-job597546531',
    );
    for (const link of links) {
      expect(link).toMatch(/^https:\/\/www\.totaljobs\.com\/job\/[^/?]+\/[^/?]+-job\d+$/);
    }
  });

  it("resolves irishjobs' relative card links against its own host", () => {
    const links = parse(fixture('irishjobs-list.html'), IJ_SEARCH);
    expect(links).toHaveLength(8);
    expect(links[0]).toBe(
      'https://www.irishjobs.ie/job/full-stack-lead/lichen-thistle-job683498159',
    );
    expect(links.at(-1)).toBe(
      'https://www.irishjobs.ie/job/web-developer/quartz-otter-job986237114',
    );
  });

  it('drops a query and lists a posting once', () => {
    const html = [
      '/job/frontend-developer/acme-job12345678?src=search&ref=x',
      'https://www.totaljobs.com/job/frontend-developer/acme-job12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html, TJ_SEARCH)).toEqual([
      'https://www.totaljobs.com/job/frontend-developer/acme-job12345678',
    ]);
  });

  it('skips company pages, related searches and other hosts', () => {
    const html = [
      '/jobs/acme?cmpId=1379586&cmp=1',
      '/jobs/frontend-developer',
      '/jobs/work-from-home/frontend-developer?postedWithin=3',
      'https://www.irishjobs.ie/job/frontend-developer/acme-job12345678',
      'https://www.example.com/job/frontend-developer/acme-job12345678',
    ]
      .map((href) => `<a href="${href}">x</a>`)
      .join('');
    expect(parse(html, TJ_SEARCH)).toEqual([]);
  });
});

describe('totaljobsHandler.parseDetailPage', () => {
  it('reads title, company, date and the whole description off the JSON-LD', () => {
    const parsed = totaljobsHandler.parseDetailPage!(fixture('totaljobs-detail.html'));
    expect(parsed.title).toBe('Senior Full-Stack Engineer (Integrations)');
    expect(parsed.company).toBe('Aspen Quarry');
    expect(parsed.date).toBe('2026-10-23T21:50:03.827Z');
    const text = markdownToText(parsed.description!);
    expect(text).toMatch(/^Job Description\s+About Russet Heron/);
    expect(text).toMatch(/let us know as part of your application and we will assist\.$/);
  });

  it('reads an irishjobs posting the same way', () => {
    const parsed = totaljobsHandler.parseDetailPage!(fixture('irishjobs-detail.html'));
    expect(parsed.title).toBe('Forward Deployed Software Engineer');
    expect(parsed.company).toBe('Granite Bison');
    expect(parsed.date).toBe('2026-10-24T01:55:09.55Z');
    expect(markdownToText(parsed.description!)).toMatch(
      /^Location: Dublin, Ireland \(Hybrid\/On-site\)/,
    );
  });

  it('leaves the recommended jobs out of the description', () => {
    const html = fixture('totaljobs-detail.html');
    expect(html).toContain('data-at="jobAdRecommenderBottom"');
    const description = totaljobsHandler.parseDetailPage!(html).description!;
    expect(description).not.toContain('Published:');
  });
});

describe('totaljobsHandler.parseWorkTypes', () => {
  const parse = (page: string) => totaljobsHandler.parseWorkTypes!(page);

  it("reads the arrangement after the contract in the posting's header", () => {
    expect(parse(fixture('totaljobs-detail.html'))).toEqual(['remote']);
    expect(parse(fixture('totaljobs-detail-hybrid.html'))).toEqual(['hybrid']);
    expect(parse(fixture('irishjobs-detail.html'))).toEqual(['hybrid']);
    expect(parse(contractRow('Temporary Contract; On-site'))).toEqual(['on-site']);
  });

  it('reads a hybrid posting as hybrid although its JSON-LD says TELECOMMUTE', () => {
    const html = fixture('totaljobs-detail-hybrid.html');
    expect(html).toContain('"jobLocationType":"TELECOMMUTE"');
    expect(parse(html)).toEqual(['hybrid']);
  });

  it('reads a header stating no arrangement as unknown, whatever the title says', () => {
    expect(parse(contractRow('Permanent Contract'))).toEqual([]);
    expect(parse(`<h1>Remote Frontend Developer</h1>${contractRow('Contract')}`)).toEqual([]);
  });
});

describe('totaljobsHandler.parseLocation', () => {
  it('reads the JSON-LD address of a posting that is not remote', () => {
    expect(totaljobsHandler.parseLocation!(fixture('totaljobs-detail-hybrid.html'))).toBe(
      'Milton Keynes, South East, GB',
    );
    expect(totaljobsHandler.parseLocation!(fixture('irishjobs-detail.html'))).toBe(
      'Dublin, County Dublin, Leinster, IE',
    );
  });
});

describe('totaljobsHandler.parseLocation', () => {
  it('reports the hiring country for a remote posting and the place for the rest', () => {
    // The JSON-LD address of a remote posting is the employer's seat, not where it hires.
    expect(totaljobsHandler.parseLocation!(fixture('totaljobs-detail.html'))).toBe('GB');
    expect(totaljobsHandler.parseLocation!(fixture('totaljobs-detail-hybrid.html'))).toBe(
      'Milton Keynes, South East, GB',
    );
  });
});
