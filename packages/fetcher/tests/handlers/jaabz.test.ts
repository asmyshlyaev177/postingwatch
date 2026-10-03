import { describe, it, expect } from 'vitest';
import { jaabzHandler } from '#src/handlers/jaabz.js';

describe("jaabzHandler.parseWorkTypes (the posting's own badge)", () => {
  const page = (benefits: string) =>
    '<nav><a href="/jobs/programming/remote">Remote</a></nav>' +
    '<div class="job-hero-header"><h1 class="hero-title">Senior Frontend Engineer</h1>' +
    `<div class="hero-benefits-line">${benefits}</div></div>`;
  const parse = (html: string) => jaabzHandler.parseWorkTypes!(html);

  it('reads the remote badge', () => {
    expect(
      parse(page('<span class="hero-benefit-inline remote-inline"><i></i> Remote </span>')),
    ).toEqual(['remote']);
  });

  // The nav links "Remote" on every page, which the text scan took for the posting's.
  it('is unknown without the badge', () => {
    expect(
      parse(page('<span class="hero-benefit-inline visa-inline"><i></i> Visa Sponsorship </span>')),
    ).toEqual([]);
  });
});

describe('jaabzHandler.parseDetailPage (the description)', () => {
  const BODY =
    '<p>About Larkspur Labs</p><p>Larkspur Labs builds scheduling software for clinics.</p>' +
    '<p>You will build booking flows in React and TypeScript, own the component library, ' +
    'and work with the API team on contracts. We want five years of frontend work.</p>';
  const page = (shown: string, jsonLd: string) =>
    `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: jsonLd })}</script>` +
    `<div class="job-details-modern"><div class="ai-summary-card">AI Summary</div>` +
    `<div class="content-single">${shown}</div></div>`;
  const description = (html: string) => jaabzHandler.parseDetailPage!(html).description ?? '';

  // 2026-10-03: a posting's page showed only its first line, "About <company>"; its JSON-LD
  // still held the whole text.
  it('reads the JSON-LD text when the page shows less of the posting', () => {
    const got = description(page('<p>About Larkspur Labs</p>', BODY));
    expect(got).toContain('own the component library');
  });

  // Other pages show more than their JSON-LD, which is cut short.
  it('keeps the shown text when it is the longer one', () => {
    const got = description(page(BODY, '<p>About Larkspur Labs</p>'));
    expect(got).toContain('own the component library');
  });
});
