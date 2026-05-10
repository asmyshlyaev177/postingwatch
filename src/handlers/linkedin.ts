import type { SiteHandler, ExtractContext } from './types.js';

async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  const cardSelector = `[aria-label^="Dismiss "][aria-label$=" job"]`;

  // Step 1: poll up to 10s for at least one card to appear (LinkedIn renders async).
  let initial = 0;
  for (let i = 0; i < 20; i++) {
    initial = (await ctx.evaluate(
      `document.querySelectorAll(${JSON.stringify(cardSelector)}).length`,
    )) as number;
    if (initial > 0) break;
    await ctx.sleep(500);
  }
  console.log(`[linkedin] Initial cards after wait: ${initial}`);

  // Step 2: scroll the listing to trigger lazy-loading of more cards.
  // The job-list pane is a scrollable container near the cards.
  for (let pass = 0; pass < 5; pass++) {
    await ctx.evaluate(`(() => {
      const btn = document.querySelector(${JSON.stringify(cardSelector)});
      const card = btn?.closest('li') ?? btn?.parentElement;
      let el = card?.parentElement;
      while (el && el !== document.body) {
        const cs = getComputedStyle(el);
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
          el.scrollTop = el.scrollHeight;
          return true;
        }
        el = el.parentElement;
      }
      window.scrollTo(0, document.body.scrollHeight);
      return false;
    })()`);
    await ctx.sleep(800);
  }

  const count = (await ctx.evaluate(
    `document.querySelectorAll(${JSON.stringify(cardSelector)}).length`,
  )) as number;
  console.log(`[linkedin] Found ${count} job cards via dismiss buttons (after scroll)`);

  // If we found nothing, dump a page-text snippet so we can tell empty-results
  // apart from login wall, layout change, or rate-limit page.
  if (count === 0) {
    const snippet = (await ctx.evaluate(
      `(document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim().slice(0, 280)`,
    )) as string;
    console.log(`[linkedin]   page snippet: "${snippet}"`);
  }

  const jobIds = new Set<string>();
  let kept = 0;
  let skipped = 0;

  for (let i = 0; i < count; i++) {
    // Always target index 0 — each dismiss removes the card, shifting the list.
    // Snippet of card text for diagnostics — also lets us pre-filter cheaply.
    const cardText = (await ctx.evaluate(`(() => {
      const btn = document.querySelectorAll('[aria-label^="Dismiss "][aria-label$=" job"]')[0];
      const card = btn?.closest('li') ?? btn?.parentElement;
      return (card?.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 160);
    })()`)) as string;

    // Click into the card and capture its currentJobId. We no longer pre-filter
    // by "Remote" — that filtering belongs in the LinkedIn URL (f_WT=2) or in
    // the downstream relevance LLM. Otherwise non-remote searches collect 0 jobs.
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

    // Read the workplace-type marker from the detail pane that just opened.
    // LinkedIn renders these as bullet-separated tokens like "Full-time · Remote · Mid-Senior".
    // We accept "Remote" only and reject "Hybrid" / "On-site". Cards with no
    // workplace marker visible in the detail pane are dropped (uncertain → skip).
    const workplace = (await ctx.evaluate(`(() => {
      const txt = (document.querySelector('main')?.innerText ?? document.body.innerText ?? '')
        .replace(/\\s+/g, ' ');
      const m = txt.match(/(Remote|Hybrid|On[\\s-]?site)\\s*[·•|,]/i)
            ?? txt.match(/[·•|,]\\s*(Remote|Hybrid|On[\\s-]?site)/i);
      return (m?.[1] ?? '').toLowerCase();
    })()`)) as string;

    const isRemote = workplace === 'remote';

    if (jobId && isRemote) {
      jobIds.add(jobId);
      kept++;
    } else if (jobId) {
      skipped++;
      console.log(
        `[linkedin]   skipped non-remote (workplace="${workplace || '?'}"): ${jobId} — "${cardText}"`,
      );
    } else {
      skipped++;
      console.log(`[linkedin]   no currentJobId after click — card text: "${cardText}"`);
    }

    // Dismiss the card so it won't reappear and the list shifts correctly.
    await ctx.evaluate(
      `document.querySelectorAll('[aria-label^="Dismiss "][aria-label$=" job"]')[0]?.click()`,
    );
    await ctx.sleep(300);
  }

  console.log(`[linkedin] collected ${kept} job ids (${skipped} skipped)`);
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
