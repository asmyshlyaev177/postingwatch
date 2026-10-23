import { describe, it, expect } from 'vitest';
import { wellfoundHandler } from '#src/handlers/wellfound.js';

describe('wellfoundHandler.parseWorkTypes (the "Remote Work Policy" field)', () => {
  const policy = (value: string) =>
    '<div class="grid grid-cols-1 gap-6"><div><span class="text-md font-semibold">Job Location</span>' +
    '<div class="flex flex-wrap"><div><a href="/location/san-francisco">San Francisco</a></div></div></div>' +
    `<div><span class="text-md font-semibold">Remote Work Policy</span><p>${value}</p></div></div>`;
  const parse = (html: string) => wellfoundHandler.parseWorkTypes!(html);

  it.each([
    ['Remote only', ['remote']],
    ['In office', ['on-site']],
    // The two mixed policies: each offers every arrangement it names.
    ['Onsite or remote', ['on-site', 'remote']],
    ['In office - WFH flexibility', ['hybrid', 'on-site']],
  ])('reads %s', (value, workTypes) => {
    expect(parse(policy(value))).toEqual(workTypes);
  });

  // The field's own label says "Remote": the text scan read every posting as remote.
  it('reads nothing from the label alone', () => {
    expect(parse(policy(''))).toEqual([]);
  });
});
