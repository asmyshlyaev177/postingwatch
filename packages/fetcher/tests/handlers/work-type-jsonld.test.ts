import { describe, it, expect } from 'vitest';
import { parseWorkTypesJsonLd } from '#src/handlers/work-type.js';

const ld = (posting: Record<string, unknown>) =>
  `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', ...posting })}</script>`;

describe('parseWorkTypesJsonLd', () => {
  it('confirms remote from jobLocationType TELECOMMUTE', () => {
    expect(parseWorkTypesJsonLd(ld({ jobLocationType: 'TELECOMMUTE' }))).toEqual(['remote']);
  });

  it('reads a JobPosting nested in @graph', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@graph': [
        { '@type': 'Organization' },
        { '@type': 'JobPosting', jobLocationType: 'TELECOMMUTE' },
      ],
    })}</script>`;
    expect(parseWorkTypesJsonLd(html)).toEqual(['remote']);
  });

  it('accepts an array-valued @type and jobLocationType', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': ['JobPosting'],
      jobLocationType: ['TELECOMMUTE'],
    })}</script>`;
    expect(parseWorkTypesJsonLd(html)).toEqual(['remote']);
  });

  it('never claims hybrid or on-site — absence of the flag is not evidence', () => {
    const onsite = ld({
      jobLocation: { '@type': 'Place', address: { addressLocality: 'Berlin' } },
    });
    expect(parseWorkTypesJsonLd(onsite)).toEqual([]);
  });

  it('ignores the word "remote" elsewhere on the page', () => {
    expect(
      parseWorkTypesJsonLd('<nav>Remote Jobs</nav><h1>Head of Engineering (hybrid)</h1>'),
    ).toEqual([]);
  });

  it('ignores non-JobPosting structured data', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'WebPage',
      jobLocationType: 'TELECOMMUTE',
    })}</script>`;
    expect(parseWorkTypesJsonLd(html)).toEqual([]);
  });

  it('survives malformed JSON-LD and empty input', () => {
    expect(parseWorkTypesJsonLd('<script type="application/ld+json">{oops</script>')).toEqual([]);
    expect(parseWorkTypesJsonLd('')).toEqual([]);
  });
});
