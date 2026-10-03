import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { diceHandler } from '#src/handlers/dice.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

describe('diceHandler.parseListPageLinks', () => {
  it('extracts deduped absolute /job-detail/ URLs', () => {
    const urls = diceHandler.parseListPageLinks!(fixture('dice-list.html'));
    expect(urls.length).toBeGreaterThan(5);
    expect(new Set(urls).size).toBe(urls.length); // deduped
    for (const u of urls) {
      expect(u).toMatch(/^https:\/\/www\.dice\.com\/job-detail\/[0-9a-f-]{8,}$/i);
    }
  });
});

describe('diceHandler.parseDetailPage', () => {
  it('parses title/date/description from JSON-LD, free of header chrome', () => {
    const parsed = diceHandler.parseDetailPage!(fixture('dice-detail.html'), '');
    expect(parsed.title && parsed.title.length).toBeGreaterThan(3);
    expect(parsed.date).toMatch(/^\d{4}-\d{2}-\d{2}/); // ISO datePosted
    expect((parsed.description ?? '').length).toBeGreaterThan(200);
    // The whole point: the glued Dice work-type badge never reaches the LLM.
    expect(parsed.description).not.toMatch(/Full\s*Time(On-?site|Hybrid|Remote)/i);
  });

  it('parses a remote (TELECOMMUTE) listing the same way', () => {
    const parsed = diceHandler.parseDetailPage!(fixture('dice-detail-remote.html'), '');
    expect((parsed.description ?? '').length).toBeGreaterThan(200);
    expect(parsed.description).not.toMatch(/Full\s*TimeOn-?site/i);
    expect(parsed.title).toBeTruthy();
  });

  it('returns empty object on html with no JSON-LD', () => {
    expect(diceHandler.parseDetailPage!('<html><body>no ld</body></html>', '')).toEqual({});
  });
});

// The header badge reads "On-site" on remote postings too, so no work type is read.
describe('diceHandler.parseLocation (the JSON-LD address)', () => {
  it('reads the place', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      jobLocation: {
        '@type': 'Place',
        address: {
          '@type': 'PostalAddress',
          addressLocality: 'Omaha',
          addressRegion: 'NE',
          addressCountry: 'US',
        },
      },
    })}</script>`;
    expect(diceHandler.parseLocation!(html)).toBe('Omaha, NE, US');
    expect(diceHandler.parseWorkTypes).toBeUndefined();
  });
});
