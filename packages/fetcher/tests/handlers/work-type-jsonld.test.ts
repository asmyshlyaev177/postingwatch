import { describe, it, expect } from 'vitest';
import { parseWorkTypeJsonLd } from '#src/handlers/work-type.js';

const ld = (posting: Record<string, unknown>) =>
  `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', ...posting })}</script>`;

describe('parseWorkTypeJsonLd', () => {
  it('confirms remote from jobLocationType TELECOMMUTE', () => {
    expect(parseWorkTypeJsonLd(ld({ jobLocationType: 'TELECOMMUTE' }))).toBe('remote');
  });

  it('reads a JobPosting nested in @graph', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@graph': [
        { '@type': 'Organization' },
        { '@type': 'JobPosting', jobLocationType: 'TELECOMMUTE' },
      ],
    })}</script>`;
    expect(parseWorkTypeJsonLd(html)).toBe('remote');
  });

  it('accepts an array-valued @type and jobLocationType', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': ['JobPosting'],
      jobLocationType: ['TELECOMMUTE'],
    })}</script>`;
    expect(parseWorkTypeJsonLd(html)).toBe('remote');
  });

  it('never claims hybrid or on-site — absence of the flag is not evidence', () => {
    const onsite = ld({
      jobLocation: { '@type': 'Place', address: { addressLocality: 'Berlin' } },
    });
    expect(parseWorkTypeJsonLd(onsite)).toBeNull();
  });

  it('ignores the word "remote" elsewhere on the page', () => {
    expect(
      parseWorkTypeJsonLd('<nav>Remote Jobs</nav><h1>Head of Engineering (hybrid)</h1>'),
    ).toBeNull();
  });

  it('ignores non-JobPosting structured data', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'WebPage',
      jobLocationType: 'TELECOMMUTE',
    })}</script>`;
    expect(parseWorkTypeJsonLd(html)).toBeNull();
  });

  it('survives malformed JSON-LD and empty input', () => {
    expect(parseWorkTypeJsonLd('<script type="application/ld+json">{oops</script>')).toBeNull();
    expect(parseWorkTypeJsonLd('')).toBeNull();
  });
});
