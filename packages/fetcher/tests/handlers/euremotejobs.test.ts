import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '@postingwatch/core/config';
import { euremotejobsHandler } from '#src/handlers/euremotejobs.js';
import type { ExtractContext } from '#src/handlers/types.js';

const locFixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures/locations', name), 'utf8');

async function withExcluded(needles: string[]) {
  vi.resetModules();
  vi.doMock('@postingwatch/core/config', () => ({
    config: { excludedLocations: needles, dataDir: '/tmp' },
  }));
  const handlerMod = await import('#src/handlers/euremotejobs.js');
  const locMod = await import('@postingwatch/core/location/location');
  return {
    handler: handlerMod.euremotejobsHandler,
    locationExcluded: (loc: string | null) => locMod.placeExclusion(loc) === 'excluded',
  };
}

// ── parseListPageLinks ───────────────────────────────────────────────────────

describe('euremotejobsHandler.parseListPageLinks', () => {
  const parse = (html: string) => euremotejobsHandler.parseListPageLinks!(html);

  it('extracts /job/<slug>/ URLs from job-card-link anchors', () => {
    const html = `
      <ul class="job-listings-container">
        <li><a class="job-card-link" href="https://euremotejobs.com/job/senior-react-dev/">A</a></li>
        <li><a class="job-card-link" href="https://euremotejobs.com/job/lead-react-native/">B</a></li>
      </ul>
    `;
    expect(parse(html).sort()).toEqual([
      'https://euremotejobs.com/job/lead-react-native/',
      'https://euremotejobs.com/job/senior-react-dev/',
    ]);
  });

  it('deduplicates anchors that point to the same URL (image + title wrappers)', () => {
    const html = `
      <a class="job-card-link" href="https://euremotejobs.com/job/dup/"><img /></a>
      <a class="job-card-link" href="https://euremotejobs.com/job/dup/">Dup</a>
    `;
    expect(parse(html)).toEqual(['https://euremotejobs.com/job/dup/']);
  });

  it('ignores non-job-card anchors and unrelated paths', () => {
    const html = `
      <a class="job-card-link" href="https://euremotejobs.com/job/keep/">keep</a>
      <a class="job-card-link" href="https://euremotejobs.com/blog/post/">blog</a>
      <a href="https://euremotejobs.com/job/no-class/">no class</a>
    `;
    expect(parse(html)).toEqual(['https://euremotejobs.com/job/keep/']);
  });

  it('returns an empty array when the page has no job cards', () => {
    expect(parse('<div></div>')).toEqual([]);
  });
});

// ── applyFilters ─────────────────────────────────────────────────────────────

function makeCtx(overrides: Partial<ExtractContext> = {}): {
  ctx: ExtractContext;
  calls: { type: Array<[string, string]>; click: string[]; waitFor: string[] };
} {
  const calls = {
    type: [] as Array<[string, string]>,
    click: [] as string[],
    waitFor: [] as string[],
  };
  const ctx: ExtractContext = {
    evaluate: vi.fn(),
    sleep: vi.fn().mockResolvedValue(undefined),
    waitMs: 0,
    type: vi.fn(async (selector: string, text: string) => {
      calls.type.push([selector, text]);
    }),
    click: vi.fn(async (selector: string) => {
      calls.click.push(selector);
    }),
    waitFor: vi.fn(async (selector: string) => {
      calls.waitFor.push(selector);
      return true;
    }),
    humanScroll: vi.fn().mockResolvedValue(undefined),
    humanClick: vi.fn().mockResolvedValue(true),
    alertChallenge: vi.fn().mockResolvedValue(undefined),
    withSoundOn: <T>(wait: () => Promise<T>) => wait(),
    readRedirect: async () => null,
    ...overrides,
  };
  return { ctx, calls };
}

describe('euremotejobsHandler.applyFilters', () => {
  it('types the keyword, opens the language panel, ticks English, submits, and waits for results', async () => {
    const { ctx, calls } = makeCtx();
    await euremotejobsHandler.applyFilters!(ctx);

    // The first search, so a search for another field types its own term.
    expect(calls.type).toEqual([['#erj-keyword-input', config.googleSearchKeywords[0]]]);
    expect(calls.click).toEqual([
      '#btn-language',
      'input.erj-filter[value="english"]',
      '#erj-search-btn',
      '#load-more-jobs',
    ]);
    // Waits for the keyword input, then the english checkbox, then results,
    // then the "Load More Jobs" button before clicking it once.
    expect(calls.waitFor).toEqual([
      '#erj-keyword-input',
      'input.erj-filter[value="english"]',
      'a.job-card-link',
      '#load-more-jobs',
    ]);
  });

  it('bails early when the keyword input never appears', async () => {
    const { ctx, calls } = makeCtx({
      waitFor: vi.fn(async (selector: string) => {
        if (selector === '#erj-keyword-input') return false;
        return true;
      }),
    });
    await euremotejobsHandler.applyFilters!(ctx);

    expect(calls.type).toEqual([]);
    expect(calls.click).toEqual([]);
  });

  it('still submits the search even if the language checkbox is missing', async () => {
    const { ctx, calls } = makeCtx({
      waitFor: vi.fn(async (selector: string) => {
        if (selector === 'input.erj-filter[value="english"]') return false;
        return true;
      }),
    });
    await euremotejobsHandler.applyFilters!(ctx);

    expect(calls.type).toEqual([['#erj-keyword-input', config.googleSearchKeywords[0]]]);
    expect(calls.click).toContain('#erj-search-btn');
    // The english checkbox is not clicked because waitFor returned false for it.
    expect(calls.click).not.toContain('input.erj-filter[value="english"]');
  });
});

// ── parseLocation ────────────────────────────────────────────────────────────

describe('euremotejobsHandler.parseLocation', () => {
  const parse = (html: string) => euremotejobsHandler.parseLocation!(html);

  it('reads regions from .location', () => {
    expect(parse(locFixture('euremotejobs-detail-1.html'))).toBe('Europe');
    expect(parse(locFixture('euremotejobs-detail-2.html'))).toBe('Worldwide');
    expect(parse(locFixture('euremotejobs-detail-3.html'))).toBe('EMEA');
  });

  it('returns null when no .location node is present', () => {
    expect(parse('<div></div>')).toBeNull();
  });
});

describe('euremotejobsHandler location filtering', () => {
  it('excludes a Europe-tagged entry when EXCLUDED_LOCATIONS=europe', async () => {
    const { handler, locationExcluded } = await withExcluded(['europe']);
    const loc = handler.parseLocation!(locFixture('euremotejobs-detail-1.html'));
    expect(locationExcluded(loc)).toBe(true);
  });

  it('keeps a Worldwide entry when excluding india', async () => {
    const { handler, locationExcluded } = await withExcluded(['india']);
    const loc = handler.parseLocation!(locFixture('euremotejobs-detail-2.html'));
    expect(locationExcluded(loc)).toBe(false);
  });
});

describe('euremotejobsHandler config', () => {
  it('reads one posting at a time', () => {
    expect(euremotejobsHandler.maxFetchWorkers).toBe(1);
  });
});
