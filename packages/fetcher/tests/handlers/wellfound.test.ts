import { describe, it, expect } from 'vitest';
import { wellfoundHandler } from '#src/handlers/wellfound.js';

describe('wellfoundHandler.parseWorkType (the "Remote Work Policy" field)', () => {
  const policy = (value: string) =>
    '<div class="grid grid-cols-1 gap-6"><div><span class="text-md font-semibold">Job Location</span>' +
    '<div class="flex flex-wrap"><div><a href="/location/san-francisco">San Francisco</a></div></div></div>' +
    `<div><span class="text-md font-semibold">Remote Work Policy</span><p>${value}</p></div></div>`;
  const parse = (html: string) => wellfoundHandler.parseWorkType!(html);

  it.each([
    ['Remote only', 'remote'],
    ['In office', 'on-site'],
  ])('reads %s', (value, workType) => {
    expect(parse(policy(value))).toBe(workType);
  });

  // The field's own label says "Remote": the text scan read every posting as remote.
  it('reads nothing from the label alone', () => {
    expect(parse(policy(''))).toBeNull();
  });

  it('leaves the mixed policies unknown until a posting can carry several work types', () => {
    expect(parse(policy('Onsite or remote'))).toBeNull();
    expect(parse(policy('In office - WFH flexibility'))).toBeNull();
  });
});
