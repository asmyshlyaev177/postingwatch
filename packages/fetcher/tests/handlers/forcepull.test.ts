import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { forcepullHandler } from '#src/handlers/forcepull.js';

const fixture = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '../fixtures', name), 'utf8');

const list = fixture('forcepull-list.html');
const worldwide = fixture('forcepull-detail.html');
const usOnly = fixture('forcepull-detail-us-only.html');
const americas = fixture('forcepull-detail-americas.html');

describe('forcepullHandler.parseListPageLinks', () => {
  const links = forcepullHandler.parseListPageLinks!(list);

  it('extracts absolute /jobs/{id}-{slug} detail URLs', () => {
    expect(links).toContain('https://forcepull.com/jobs/91-senior-product-designer');
    expect(links.length).toBeGreaterThan(10);
    expect(links.every((u) => /^https:\/\/forcepull\.com\/jobs\/\d+-/.test(u))).toBe(true);
  });

  it('excludes nav / category / pagination links', () => {
    expect(links).not.toContain('https://forcepull.com/jobs/new');
    expect(links.some((u) => u.includes('category='))).toBe(false);
    expect(links.some((u) => u.includes('page='))).toBe(false);
  });

  it('deduplicates', () => {
    expect(new Set(links).size).toBe(links.length);
  });
});

describe('forcepullHandler.parseDetailPage', () => {
  it('reads title/company/date/description from JSON-LD', () => {
    const meta = forcepullHandler.parseDetailPage!(worldwide);
    expect(meta.title).toBe('Senior Product Designer');
    expect(meta.company).toBe('Maple Dune');
    expect(meta.date).toBe('2026-06-22T01:11:34Z');
    expect(meta.description).toContain('Design is central');
  });
});

describe('forcepullHandler.parseWorkTypes', () => {
  it('detects remote', () => {
    expect(forcepullHandler.parseWorkTypes!(worldwide)).toEqual(['remote']);
  });
});

describe('forcepullHandler.shouldSkipDetail region filter', () => {
  const skip = (html: string) => forcepullHandler.shouldSkipDetail!(html);

  it('keeps Worldwide roles', () => {
    expect(skip(worldwide)).toBeNull();
  });

  it('keeps Americas roles', () => {
    expect(skip(americas)).toBeNull();
  });

  it('drops "US only" roles when not in ALLOWED_LOCATIONS', () => {
    expect(skip(usOnly)).toBe('region=US only');
  });

  it('drops a "US only" role even when its description says it hires from anywhere', () => {
    const claim = '<p>We are fully distributed: work from anywhere in the world.</p>';
    const body = '<div class="prose rich-text">';
    const page = usOnly.replace(body, body + claim);
    expect(page).toContain(claim);
    expect(skip(page)).toBe('region=US only');
  });

  it('keeps an unknown region (no Location fact)', () => {
    expect(skip('<html><body><p>no facts here</p></body></html>')).toBeNull();
  });

  it('keeps "US only" when ALLOWED_LOCATIONS includes the US', async () => {
    vi.resetModules();
    vi.doMock('@postingwatch/core/config', () => ({
      config: { allowedLocations: ['us'], workTypes: [], dataDir: '/tmp' },
    }));
    const { forcepullHandler: h } = await import('#src/handlers/forcepull.js');
    expect(h.shouldSkipDetail!(usOnly)).toBeNull();
    vi.doUnmock('@postingwatch/core/config');
    vi.resetModules();
  });
});
