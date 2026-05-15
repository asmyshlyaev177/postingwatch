import * as cheerio from 'cheerio';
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

    // Workplace filtering is done in shouldSkipDetail against the standalone
    // detail page — the search-results layout mixes neighboring cards' text
    // into main.innerText, so we can't reliably detect workplace here.
    if (jobId) {
      jobIds.add(jobId);
      kept++;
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

function shouldSkipDetail(html: string): boolean {
  if (!html) return false;
  const $ = cheerio.load(html);
  $('script,style,noscript,svg').remove();
  const pageText = ($.root().text() ?? '').replace(/\s{2,}/g, ' ').trim();

  const lc = pageText.toLowerCase();
  if (lc.includes('over 100 people clicked apply')) return true;
  // LinkedIn also shows raw counts like "183 applicants" or "100+ applicants".
  // Treat anything >=100 as too competitive to be worth pursuing.
  const applicantsMatch = lc.match(/(\d[\d,]*)\+?\s+applicants?\b/);
  if (applicantsMatch) {
    const n = parseInt(applicantsMatch[1].replace(/,/g, ''), 10);
    if (Number.isFinite(n) && n >= 100) {
      console.log(`[linkedin]   detail filter: skipping (${n} applicants)`);
      return true;
    }
  }
  if (/\bover\s+\d[\d,]*\s+applicants?\b/.test(lc)) return true;

  // Workplace-type filter. On the standalone detail page the top card sits
  // before "About the job" — that anchor lets us isolate the bullet line
  // ("On-site Full-time" / "Hybrid Full-time" / "Remote ..."). Scoping
  // matters because the description body can contain "remote"/"on-site" in
  // unrelated contexts.
  //
  // The pageText we receive comes from textContent, which concatenates
  // adjacent elements with no separator ("LinkedInOn-siteFull-timeApply…").
  // We re-insert spaces at lowercase→Uppercase transitions so word
  // boundaries (\b) work for matching.
  const aboutIdx = pageText.indexOf('About the job');
  const topCard = (aboutIdx > 0 ? pageText.slice(0, aboutIdx) : pageText.slice(0, 1500))
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ');
  let workplace = '';
  if (/\bOn[\s-]?site\b/i.test(topCard)) workplace = 'on-site';
  else if (/\bHybrid\b/i.test(topCard)) workplace = 'hybrid';
  else if (/\bRemote\b/i.test(topCard)) workplace = 'remote';

  if (workplace !== 'remote') {
    console.log(`[linkedin]   detail filter: skipping (workplace="${workplace || 'unknown'}")`);
    return true;
  }
  return false;
}

export const linkedinSearchHandler: SiteHandler = {
  interactiveExtract,
  shouldSkipDetail,
};
