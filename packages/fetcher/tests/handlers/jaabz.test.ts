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
