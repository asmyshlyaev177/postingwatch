import { describe, it, expect, vi } from 'vitest';
import { wttjHandler } from '#src/handlers/welcometothejungle.js';
import type { ExtractContext } from '#src/handlers/types.js';
import { DETAIL_SOURCE, interactiveExtractOf } from '#src/handlers/types.js';

function makeCtx(count: number | null): ExtractContext {
  return {
    evaluate: vi.fn().mockResolvedValue(count),
    sleep: vi.fn().mockResolvedValue(undefined),
    waitMs: 0,
    type: vi.fn(),
    click: vi.fn(),
    waitFor: vi.fn().mockResolvedValue(true),
    humanScroll: vi.fn().mockResolvedValue(undefined),
    humanClick: vi.fn().mockResolvedValue(true),
    alertChallenge: vi.fn().mockResolvedValue(undefined),
    withSoundOn: <T>(wait: () => Promise<T>) => wait(),
    readRedirect: async () => null,
  };
}

describe('wttjHandler.interactiveExtract', () => {
  it('returns [] when the "All your matches" card is absent (null)', async () => {
    expect(await interactiveExtractOf(wttjHandler)!(makeCtx(null))).toEqual([]);
  });

  it('returns [] when the card shows 0 matches', async () => {
    expect(await interactiveExtractOf(wttjHandler)!(makeCtx(0))).toEqual([]);
  });

  it('returns a date-keyed URL when there are matches', async () => {
    const [url] = await interactiveExtractOf(wttjHandler)!(makeCtx(2));
    expect(url).toMatch(
      /^https:\/\/app\.welcometothejungle\.com\/jobs#wttj-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/,
    );
  });

  it('key contains no count — only the timestamp', async () => {
    const [url] = await interactiveExtractOf(wttjHandler)!(makeCtx(7));
    // Hash must not contain any digit sequence beyond the timestamp components
    const hash = url.split('#')[1];
    expect(hash).toMatch(/^wttj-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}$/);
  });
});

describe('wttjHandler status-only entries', () => {
  it('returns a fixed label for any URL', () => {
    const source = wttjHandler.detailSource;
    if (source?.kind !== DETAIL_SOURCE.none) throw new Error('wttj is a status-only board');
    expect(source.entryTitle('https://app.welcometothejungle.com/jobs#wttj-2026-05-20-14-30')).toBe(
      'New matches on Welcome to the Jungle',
    );
  });
});
