import type { SiteHandler, ExtractContext } from './types.js';

async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  // Each job card has a "Dismiss {Title} job" button — use them to count and locate cards.
  const count = (await ctx.evaluate(
    `document.querySelectorAll('[aria-label^="Dismiss "][aria-label$=" job"]').length`,
  )) as number;

  console.log(`[linkedin] Found ${count} job cards via dismiss buttons`);

  const jobIds = new Set<string>();

  for (let i = 0; i < count; i++) {
    // Always target index 0 — each dismiss removes the card, shifting the list.

    // Check work type before opening the detail — skip non-remote cards cheaply.
    const isRemote = (await ctx.evaluate(`(() => {
      const btn = document.querySelectorAll('[aria-label^="Dismiss "][aria-label$=" job"]')[0];
      const card = btn?.closest('li') ?? btn?.parentElement;
      return /\\bRemote\\b/i.test(card?.textContent ?? '');
    })()`)) as boolean;

    if (isRemote) {
      await ctx.evaluate(`{
        const btn = document.querySelectorAll('[aria-label^="Dismiss "][aria-label$=" job"]')[0];
        const card = btn?.closest('li') ?? btn?.parentElement;
        const target = card?.querySelector('a, button:not([aria-label^="Dismiss"])') ?? card;
        target?.click();
      }`);

      await ctx.sleep(ctx.waitMs);

      const jobId = (await ctx.evaluate(
        `new URLSearchParams(window.location.search).get('currentJobId')`,
      )) as string | null;

      if (jobId) jobIds.add(jobId);
    }

    // Dismiss the card so it won't reappear and the list shifts correctly.
    await ctx.evaluate(
      `document.querySelectorAll('[aria-label^="Dismiss "][aria-label$=" job"]')[0]?.click()`,
    );
    await ctx.sleep(300);
  }

  return [...jobIds].map((id) => `https://www.linkedin.com/jobs/view/${id}/`);
}

function shouldSkipDetail(pageText: string): boolean {
  const lc = pageText.toLowerCase();
  return lc.includes('over 100 people clicked apply');
}

export const linkedinSearchHandler: SiteHandler = {
  interactiveExtract,
  shouldSkipDetail,
};
