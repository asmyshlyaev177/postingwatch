import { describe, it, expect } from 'vitest';
import { parseLocationGeneric } from '#src/handlers/location.js';

// ── parseLocationGeneric: JSON-LD extraction ─────────────────────────────────

const jsonLd = (posting: object) =>
  `<html><head><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    ...posting,
  })}</script></head><body></body></html>`;

describe('parseLocationGeneric', () => {
  it('reads jobLocation.address when present', () => {
    const html = jsonLd({
      jobLocation: { '@type': 'Place', address: { addressCountry: 'India' } },
    });
    expect(parseLocationGeneric(html)).toBe('India');
  });

  it('falls back to applicantLocationRequirements for remote postings without jobLocation', () => {
    const html = jsonLd({
      jobLocationType: 'TELECOMMUTE',
      applicantLocationRequirements: [{ '@type': 'Country', name: 'India' }],
    });
    expect(parseLocationGeneric(html)).toBe('India');
  });

  it('prefers jobLocation over applicantLocationRequirements when both exist', () => {
    const html = jsonLd({
      jobLocation: { '@type': 'Place', address: { addressCountry: 'Germany' } },
      applicantLocationRequirements: [{ '@type': 'Country', name: 'India' }],
    });
    expect(parseLocationGeneric(html)).toBe('Germany');
  });

  it('returns null when no location data exists', () => {
    expect(parseLocationGeneric(jsonLd({ jobLocationType: 'TELECOMMUTE' }))).toBeNull();
  });
});
