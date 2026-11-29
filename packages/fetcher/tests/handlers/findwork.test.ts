import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { findworkHandler } from '#src/handlers/findwork.js';

const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/findwork.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.findworkHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

describe('findworkHandler.parseLocation', () => {
  const p = (html: string) => findworkHandler.parseLocation!(html);

  it('reads the location segment after the pipe', () => {
    expect(p(locFixture('findwork-detail-2.html'))).toBe('Remote (Us)');
    expect(p(locFixture('findwork-detail-3.html'))).toBe('Remote (Germany)');
  });

  it('returns null when the company line has no pipe-separated location', () => {
    expect(p(locFixture('findwork-detail-1.html'))).toBeNull();
  });

  // The live page's shape: JSON-LD keeps the source post's casing, the header title-cases it.
  const livePage = (locality: string | null, header: string) => `<html><head>
    <script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      hiringOrganization: { '@type': 'Organization', name: 'Acme' },
      jobLocation: {
        '@type': 'Place',
        address: { '@type': 'PostalAddress', addressLocality: locality },
      },
    })}</script></head>
    <body><h2>Frontend Engineer</h2><small class="d-block">${header}</small></body></html>`;

  it('reads the JSON-LD location first, as the source post wrote it', () => {
    expect(
      p(livePage('Atlanta (hybrid) or REMOTE (US)', 'Acme | Atlanta (Hybrid) Or Remote (Us)')),
    ).toBe('Atlanta (hybrid) or REMOTE (US)');
  });

  it('falls back to the header, and reads no location where the source post had none', () => {
    expect(p(livePage(null, 'Acme | Berlin, Germany'))).toBe('Berlin, Germany');
    expect(p(livePage(null, 'Acme'))).toBeNull();
  });
});

describe('findworkHandler location filtering', () => {
  it('excludes "Remote (Germany)" when EXCLUDED_LOCATIONS=germany', async () => {
    const { handler, locationExcluded } = await withExcluded(['germany']);
    const loc = handler.parseLocation!(locFixture('findwork-detail-3.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps a missing-location entry (null → keep)', async () => {
    const { handler, locationExcluded } = await withExcluded(['germany']);
    const loc = handler.parseLocation!(locFixture('findwork-detail-1.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});

describe('findworkHandler.parseDetailPage', () => {
  const parse = (name: string) =>
    findworkHandler.parseDetailPage!(locFixture(name), '').description ?? '';

  it('extracts the posting body from every committed fixture', () => {
    for (const n of [
      'findwork-detail-1.html',
      'findwork-detail-2.html',
      'findwork-detail-3.html',
    ]) {
      expect(parse(n).length, n).toBeGreaterThanOrEqual(200);
    }
  });

  it('returns the posting itself, without the surrounding page chrome', () => {
    const body = parse('findwork-detail-2.html');
    expect(body).toContain('Instinct Science is the AI leader in veterinary medicine');
    expect(body).not.toContain('Date listed');
    expect(body).not.toContain('Found on');
    expect(body).not.toContain('Keywords');
  });
});

describe('findworkHandler.parseDetailPage — a split posting', () => {
  const para = (n: number, word: string) => `<p>${`${word} `.repeat(n).trim()}</p>`;

  it('joins the posting’s paragraphs instead of keeping the longest', () => {
    const html = `<html><body>
      ${para(60, 'alpha')}
      ${para(40, 'bravo')}
      <p>Date listed 2 months ago</p>
    </body></html>`;

    const body = findworkHandler.parseDetailPage!(html, '').description ?? '';
    expect(body).toContain('alpha');
    expect(body).toContain('bravo');
    expect(body).not.toContain('Date listed');
  });
});

describe('findworkHandler.parseWorkTypes (the "Remote" field)', () => {
  const field = (caption: string, value: string) =>
    `<div class="mr-4 mb-2"><p class="caption gray-800 mb-0">${caption}</p><small> ${value} </small></div>`;

  it('reads "Remote: Yes"', () => {
    expect(
      findworkHandler.parseWorkTypes!(field('Date listed', '1 day ago') + field('Remote', 'Yes')),
    ).toEqual(['remote']);
  });

  it('is unknown without the field', () => {
    expect(findworkHandler.parseWorkTypes!(field('Date listed', '1 day ago'))).toEqual([]);
  });
});
