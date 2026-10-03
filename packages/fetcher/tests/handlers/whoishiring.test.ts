import { describe, it, expect } from 'vitest';
import { whoishiringHandler as handler } from '#src/handlers/whoishiring.js';

// The markup as of 2026-10-03: a posting's page lists jobs, the linked one first, each a header;
// the linked one's text sits apart from them.
const header = (
  id: string,
  title: string,
  address: string,
  opts: { badge?: string; date?: string } = {},
) =>
  `<a href="/s/${id}"><div class="ItemHeader"><img><h1>${title}</h1><h2>Larkspur Labs</h2>` +
  '<h3><span class="category">Engineering</span><span class="kind">full-time</span></h3>' +
  `<div class="address"><i class="fa fa-building-o"></i>${address}</div>` +
  `<div class="attrs">${opts.badge ? `<span data-slot="badge">${opts.badge}</span>` : ''}</div>` +
  `<div class="ItemDate">${opts.date ?? 'Just Now'}</div></div></a>`;
const page = (...headers: string[]) =>
  `<div>${headers.join('')}</div><div><div class="ItemDescription">` +
  '<p>Larkspur Labs builds scheduling software for clinics.</p>' +
  '<p>You will build booking flows in React and TypeScript and own the component library.</p>' +
  '<p>We want five years of frontend work and care for accessible interfaces.</p></div></div>';

const BERLIN = header('gr1001', 'Senior Frontend Engineer', 'Berlin, Germany');
const REMOTE_ELSEWHERE = header('gr1002', 'Backend Engineer', '---', {
  badge: 'Remote',
  date: '3 days ago',
});

describe('whoishiringHandler', () => {
  it('lists every posting on a results page', () => {
    expect(handler.parseListPageLinks!(page(BERLIN, REMOTE_ELSEWHERE))).toEqual([
      'https://whoishiring.io/s/gr1001',
      'https://whoishiring.io/s/gr1002',
    ]);
  });

  it("reads the linked posting's header and its text", () => {
    const parsed = handler.parseDetailPage!(page(BERLIN, REMOTE_ELSEWHERE));
    expect(parsed).toMatchObject({
      title: 'Senior Frontend Engineer',
      company: 'Larkspur Labs',
      date: 'Just Now',
    });
    expect(parsed.description).toContain('own the component library');
  });

  it("reads the posting's own place, and none for its placeholder", () => {
    expect(handler.parseLocation!(page(BERLIN, REMOTE_ELSEWHERE))).toBe('Berlin, Germany');
    expect(handler.parseLocation!(page(REMOTE_ELSEWHERE, BERLIN))).toBeNull();
  });

  it("reads remote from the posting's own badge, never another job's", () => {
    expect(handler.parseWorkTypes!(page(REMOTE_ELSEWHERE, BERLIN))).toEqual(['remote']);
    expect(handler.parseWorkTypes!(page(BERLIN, REMOTE_ELSEWHERE))).toEqual([]);
  });
});
