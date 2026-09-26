import { describe, it, expect } from 'vitest';
import { hasOutsideExclusion } from '#src/location/outside-exclusion.js';

describe('hasOutsideExclusion', () => {
  // ── Fires: absolute geographic exclusions (forward clause order) ───────────
  it('fires on the motivating case (Synanetics UK health-data role)', () => {
    expect(
      hasOutsideExclusion(
        'This is a remote-first role, but you must be based in the UK and hold the right to work in the UK. Because of the health data we handle, we are unable to consider applicants outside the UK.',
      ),
    ).toBe(true);
  });

  it('fires on "cannot consider candidates ... outside"', () => {
    expect(hasOutsideExclusion('We cannot consider candidates based outside of Ireland.')).toBe(
      true,
    );
  });

  it('fires on "not able to consider applications from outside"', () => {
    expect(
      hasOutsideExclusion(
        "Unfortunately, we're not able to consider applications from outside the United States at this time.",
      ),
    ).toBe(true);
  });

  // ── Fires: reversed clause order ───────────────────────────────────────────
  it('fires on "candidates ... outside <Country> will not be considered"', () => {
    expect(hasOutsideExclusion('Candidates located outside the UK will not be considered.')).toBe(
      true,
    );
  });

  it('fires on "applicants outside <Country> will not be considered for this role"', () => {
    expect(
      hasOutsideExclusion('Applicants outside Germany will not be considered for this role.'),
    ).toBe(true);
  });

  // ── Does NOT fire: sponsorship / relocation / open-worldwide boilerplate ───
  it('does not fire on ordinary "no visa sponsorship" wording', () => {
    expect(
      hasOutsideExclusion(
        'Upsun — open to France/Germany/Spain/US. We are unable to provide visa sponsorship at this time.',
      ),
    ).toBe(false);
  });

  it('does not fire on relocation benefit language that mentions "outside"', () => {
    expect(
      hasOutsideExclusion(
        'No visa sponsorship is available; we are unable to offer relocation outside the US.',
      ),
    ).toBe(false);
  });

  it('does not fire on a worldwide-open role that welcomes applicants outside the US', () => {
    expect(
      hasOutsideExclusion(
        'This is a fully remote, worldwide role open to applicants outside the US as well.',
      ),
    ).toBe(false);
  });

  it('does not fire on "we welcome applications from outside the country"', () => {
    expect(
      hasOutsideExclusion(
        'We welcome applications from outside the country and offer full relocation support.',
      ),
    ).toBe(false);
  });

  it('does not fire on unrelated "consider"/"outside" usage in the same posting', () => {
    expect(
      hasOutsideExclusion(
        'We sponsor outside charities and community events. Candidates should consider applying early.',
      ),
    ).toBe(false);
  });

  it('does not fire on empty text', () => {
    expect(hasOutsideExclusion('')).toBe(false);
  });
});
