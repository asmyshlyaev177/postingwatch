import { describe, it, expect, vi } from 'vitest';

vi.mock('@postingwatch/core/config', () => ({
  config: { workTypes: ['remote', 'hybrid'] },
}));

vi.mock('#src/debug.js', () => ({ log: vi.fn() }));

import { linkedinSearchHandler } from '#src/handlers/linkedin.js';
import { workTypeMismatch } from '@postingwatch/core/work-type';

// Simulate exactly what the scraper does for parseWorkTypes-capable handlers.
const skipWorkType = (html: string) =>
  workTypeMismatch(
    linkedinSearchHandler.parseWorkTypes!(html),
    linkedinSearchHandler.workTypeSkipUnknown ?? false,
  );

function detailHtml(workplace: string) {
  return `
    <html><body>
      <h1>Senior React Developer</h1>
      <span>${workplace}Full-time</span>
      <div>About the job</div>
      <p>Senior React Developer at Acme. Join our team.</p>
    </body></html>
  `;
}

describe('linkedinSearchHandler — workTypes: [remote, hybrid]', () => {
  describe('parseWorkTypes + workTypeMismatch', () => {
    it('keeps remote jobs', () => {
      expect(skipWorkType(detailHtml('Remote'))).toBe(false);
    });

    it('keeps hybrid jobs (in allowed list)', () => {
      expect(skipWorkType(detailHtml('Hybrid'))).toBe(false);
    });

    it('skips on-site jobs (not in allowed list)', () => {
      expect(skipWorkType(detailHtml('On-site'))).toBe(true);
    });

    it('skips jobs with unknown workplace (workTypeSkipUnknown=true)', () => {
      const html = `
        <html><body>
          <div>Full-time</div>
          <div>About the job</div>
          <p>No workplace type mentioned anywhere.</p>
        </body></html>
      `;
      expect(skipWorkType(html)).toBe(true);
    });
  });

  it('still skips jobs with 100+ applicants regardless of workplace', () => {
    const html = `
      <html><body>
        <h1>Senior React Developer</h1>
        <span>RemoteFull-time</span>
        <div>About the job</div>
        <p>183 applicants</p>
      </body></html>
    `;
    expect(linkedinSearchHandler.shouldSkipDetail!(html)).toBe('183 applicants');
  });
});

// A served variant whose badge never rendered still carries jobLocationType.
// Without the JSON-LD fallback the null verdict leaves classifyIsRemote
// unopposed, and a description advertising office perks reads as on-site.
describe('linkedinSearchHandler — badge missing, JSON-LD present', () => {
  const officePerks =
    '<h1>Sr Staff Engineer Frontend</h1><span>Full-time</span>' +
    '<p>In Office Provided Snacks and Drinks. Gym Facilities (LA &amp; Tustin/CEC Offices).</p>';

  const withJsonLd = `
    <html><body>
      <script type="application/ld+json">
        {"@type":"JobPosting","title":"Sr Staff Engineer Frontend","jobLocationType":"TELECOMMUTE"}
      </script>
      ${officePerks}
    </body></html>
  `;

  it('reads TELECOMMUTE when no badge rendered', () => {
    expect(linkedinSearchHandler.parseWorkTypes!(withJsonLd)).toEqual(['remote']);
  });

  it('keeps the job, so the badge confirms remote against the classifier', () => {
    expect(skipWorkType(withJsonLd)).toBe(false);
  });

  it('stays null without JSON-LD, so workTypeSkipUnknown still drops', () => {
    const html = `<html><body>${officePerks}</body></html>`;
    expect(linkedinSearchHandler.parseWorkTypes!(html)).toEqual([]);
    expect(skipWorkType(html)).toBe(true);
  });
});
