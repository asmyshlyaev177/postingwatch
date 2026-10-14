import { log } from '@postingwatch/core/debug';
import { DETAIL_SOURCE, LIST_SOURCE, type SiteHandler, type ExtractContext } from './types.js';

/**
 * Personalised matches live on a dashboard, where the "All your matches" card
 * renders only when there are any.
 *
 * One date-keyed status URL per day notifies once daily while matches exist,
 * and the new key each day catches replacements that don't change the count.
 */
async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  // Wait up to 12 s for the "All your matches" card to render.
  let count: number | null = null;
  for (let i = 0; i < 24; i++) {
    count = (await ctx.evaluate(`(() => {
      const a = document.querySelector('a[data-testid="ALL_MATCHES"]');
      if (!a) return null;
      const m = (a.textContent || '').replace(/\\s+/g, ' ').trim().match(/(\\d+)/);
      return m ? Number(m[1]) : 0;
    })()`)) as number | null;
    if (count !== null) break;
    await ctx.sleep(500);
  }

  if (count === null) {
    log('[wttj] "All your matches" card not found', 'warn');
    return [];
  }
  if (count === 0) return [];

  log(`[wttj] All your matches: ${count} job${count === 1 ? '' : 's'}`);

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const ts = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}-${pad(now.getUTCHours())}-${pad(now.getUTCMinutes())}`;
  return [`https://app.welcometothejungle.com/jobs#wttj-${ts}`];
}

function entryTitle(_url: string): string {
  return 'New matches on Welcome to the Jungle';
}

export const wttjHandler: SiteHandler = {
  name: 'welcometothejungle',
  listSource: { kind: LIST_SOURCE.interactive, extract: interactiveExtract },
  // A status-only board: each sweep is one dated entry, never a posting to classify.
  detailSource: { kind: DETAIL_SOURCE.none, entryTitle },
};
