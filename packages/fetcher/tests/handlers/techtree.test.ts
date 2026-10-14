import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { techtreeHandler } from '#src/handlers/techtree.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const parseLinks = (html: string) => techtreeHandler.parseListPageLinks!(html);
const parseDetail = (html: string) => techtreeHandler.parseDetailPage!(html);

describe('techtreeHandler.parseListPageLinks', () => {
  it('extracts /job/<uuid> URLs from the live list fixture', () => {
    const links = parseLinks(fixture('techtree-list.html'));
    expect(links.length).toBeGreaterThan(0);
    expect(links).toContain('https://jobs.techtree.dev/job/6363903d-4bdf-4240-b5ae-1a8811dda070');
    for (const url of links) {
      expect(url).toMatch(/^https:\/\/jobs\.techtree\.dev\/job\/[0-9a-f-]{36}$/);
    }
  });

  it('deduplicates repeated card links', () => {
    const html = `
      <a href="/job/6363903d-4bdf-4240-b5ae-1a8811dda070">Title</a>
      <a href="https://jobs.techtree.dev/job/6363903d-4bdf-4240-b5ae-1a8811dda070">Apply</a>
      <a href="/job/f8c22a08-51fa-41ba-94cf-74be4ddc8d8f">Other</a>
    `;
    expect(parseLinks(html)).toEqual([
      'https://jobs.techtree.dev/job/6363903d-4bdf-4240-b5ae-1a8811dda070',
      'https://jobs.techtree.dev/job/f8c22a08-51fa-41ba-94cf-74be4ddc8d8f',
    ]);
  });

  it('ignores non-job links', () => {
    const html = `
      <a href="/">Home</a>
      <a href="/job/6363903d-4bdf-4240-b5ae-1a8811dda070/apply">Apply</a>
      <a href="https://example.com/job/abc">External</a>
    `;
    expect(parseLinks(html)).toHaveLength(0);
  });
});

describe('techtreeHandler.parseDetailPage', () => {
  it('reads the H1 as the title from the live detail fixture', () => {
    const { title } = parseDetail(fixture('techtree-detail.html'));
    expect(title).toBe('Senior Software Engineer');
  });

  it('falls back to JSON-LD datePosted when scripts are present', () => {
    const html = `
      <h1>Engineer</h1>
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","datePosted":"2026-05-07T10:08:32.816816"}</script>
    `;
    expect(parseDetail(html)).toEqual({
      title: 'Engineer',
      date: '2026-05-07T10:08:32.816816',
    });
  });
});

describe('techtreeHandler.parseWorkTypes', () => {
  const p = (html: string) => techtreeHandler.parseWorkTypes!(html);

  it('reads the "Work mode" value from the live fixture', () => {
    expect(p(fixture('techtree-detail.html'))).toEqual(['remote']);
  });

  it('maps Hybrid / On-site labels', () => {
    expect(p('<div>Work mode</div><div>Hybrid</div>')).toEqual(['hybrid']);
    expect(p('<div>Work mode</div><div>On-site</div>')).toEqual(['on-site']);
    expect(p('<div>Work mode</div><div>Onsite</div>')).toEqual(['on-site']);
  });

  it('is unknown when the Work mode label is missing', () => {
    expect(p('<html><body><h1>Job</h1></body></html>')).toEqual([]);
  });

  it('sets workTypeSkipUnknown so postings without a label drop out', () => {
    expect(techtreeHandler.workTypeSkipUnknown).toBe(true);
  });
});

describe('techtreeHandler.parseLocation', () => {
  const p = (html: string) => techtreeHandler.parseLocation!(html);

  it('reads the first chip after the Work mode block (production path: scripts stripped)', () => {
    expect(p(fixture('techtree-detail.html'))).toBe('Mexico');
  });

  it('skips the chip that just repeats the Work mode value', () => {
    const html = `
      <div>Work mode</div><div>Remote</div>
      <span class="inline-flex">Remote</span>
      <span class="inline-flex">Berlin, Germany</span>
    `;
    expect(p(html)).toBe('Berlin, Germany');
  });

  it('returns null when no chips are present', () => {
    expect(p('<div>Work mode</div><div>Remote</div>')).toBeNull();
  });
});

describe('techtreeHandler location filtering', () => {
  async function withExcluded(needles: string[]) {
    vi.resetModules();
    vi.doMock('@postingwatch/core/config', () => ({
      config: { excludedLocations: needles, dataDir: '/tmp' },
    }));
    const handlerMod = await import('#src/handlers/techtree.js');
    const locMod = await import('@postingwatch/core/location/location');
    return {
      handler: handlerMod.techtreeHandler,
      locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
    };
  }

  it('excludes "Mexico" when EXCLUDED_LOCATIONS=mexico', async () => {
    const { handler, locationExcluded } = await withExcluded(['mexico']);
    expect(locationExcluded(handler.parseLocation!(fixture('techtree-detail.html')))).toBe(true);
  });

  it('keeps "Mexico" when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    expect(locationExcluded(handler.parseLocation!(fixture('techtree-detail.html')))).toBe(false);
  });
});
