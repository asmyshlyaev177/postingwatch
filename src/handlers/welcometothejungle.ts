import type { SiteHandler, ExtractContext } from './types.js';

/**
 * Welcome to the Jungle (app.welcometothejungle.com) shows "All your matches"
 * as a dashboard card with a job count. We don't open individual jobs —
 * we just emit one status entry per distinct count so the user gets a
 * notification when new matches arrive.
 */
async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  // Wait up to 12s for the matches card to render.
  let count: number | null = null;
  for (let i = 0; i < 24; i++) {
    count = (await ctx.evaluate(`(() => {
      const a = document.querySelector('a[data-testid="ALL_MATCHES"]');
      if (!a) return null;
      const text = (a.textContent || '').replace(/\\s+/g, ' ').trim();
      const m = text.match(/(\\d+)\\s*job/i);
      return m ? Number(m[1]) : 0;
    })()`)) as number | null;
    if (count !== null) break;
    await ctx.sleep(500);
  }

  if (count === null) {
    console.warn('[wttj] "All your matches" card not found');
    return [];
  }

  console.log(`[wttj] All your matches: ${count} job${count === 1 ? '' : 's'}`);

  if (count === 0) return [];

  // Synthetic URL keyed by count — survives storage's stripQuery (hash is kept)
  // and yields a unique seen-key per count. Different counts → new entry.
  return [`https://app.welcometothejungle.com/jobs#wttj-matches-${count}`];
}

function entryTitle(url: string): string {
  const m = url.match(/#wttj-matches-(\d+)/);
  const n = m ? Number(m[1]) : 0;
  return `${n} new match${n === 1 ? '' : 'es'} on Welcome to the Jungle`;
}

export const wttjHandler: SiteHandler = {
  interactiveExtract,
  skipDetailFetch: true,
  entryTitle,
};
