import * as cheerio from 'cheerio';
import { log } from '@postingwatch/core/debug';
import { extractDescription, parseDetailPageGeneric } from './detail-page.js';
import { parseWorkTypesJsonLd, workTypesOf } from './work-type.js';
import { parseLocationGeneric } from './location.js';

import {
  ABOUT_THE_JOB_SELECTOR,
  DESCRIPTION_FALLBACK_SELECTORS,
  DESCRIPTION_TEXT_BOX_SELECTOR,
  isPostedDate,
  isRelativeDate,
  skipReasonOf,
  workTypeOfBadge,
} from '@postingwatch/core/linkedin-rules';
import type { WorkType } from '@postingwatch/core/types';
import { humanPause, rand } from './pace.js';
import { LIST_SOURCE, type SiteHandler, type ExtractContext } from './types.js';

const CARD_SELECTOR = `[aria-label^="Dismiss "][aria-label$=" job"]`;
const SCROLL_ID = '__postingwatch_scroll_target__';

// Job content lives in <main>, outside the modal subtree, so ripping out the
// undismissable hard-wall variant and its scroll lock is safe.
const DISMISS_AUTH_MODAL_JS = `(() => {
  let acted = false;
  document.querySelectorAll('button.modal__dismiss, button[aria-label="Dismiss"]').forEach((btn) => {
    if (btn.offsetParent !== null) { try { btn.click(); acted = true; } catch (e) {} }
  });
  document
    .querySelectorAll('.contextual-sign-in-modal, .modal--contextual-sign-in, .modal__overlay')
    .forEach((el) => { el.remove(); acted = true; });
  document.documentElement.style.overflow = '';
  document.body.style.overflow = '';
  return acted;
})()`;

// Scroll to lazy-load, click each card for its currentJobId, dismiss it to
// shift the list. Mutates `jobIds` so the caller can collect across pages.
async function harvestVisibleListing(
  ctx: ExtractContext,
  pageNum: number,
  jobIds: Set<string>,
): Promise<void> {
  // Poll up to 10s for at least one card (LinkedIn renders async).
  let initial = 0;
  for (let i = 0; i < 20; i++) {
    initial = (await ctx.evaluate(
      `document.querySelectorAll(${JSON.stringify(CARD_SELECTOR)}).length`,
    )) as number;
    if (initial > 0) break;
    await ctx.sleep(500);
  }
  log(`[linkedin] page ${pageNum}: initial cards after wait: ${initial}`);

  // Tagged for humanScroll's cursor: the pane sits several levels above the
  // dismiss button, out of reach of a static selector.
  await ctx.evaluate(`(() => {
    document.querySelectorAll('#${SCROLL_ID}').forEach((n) => n.removeAttribute('id'));
    const btn = document.querySelector(${JSON.stringify(CARD_SELECTOR)});
    const card = btn?.closest('li') ?? btn?.parentElement;
    let el = card?.parentElement;
    while (el && el !== document.body) {
      const cs = getComputedStyle(el);
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
        el.id = ${JSON.stringify(SCROLL_ID)};
        return true;
      }
      el = el.parentElement;
    }
    return false;
  })()`);

  for (let pass = 0; pass < 5; pass++) {
    await ctx.humanScroll(900 + Math.floor(Math.random() * 400), `#${SCROLL_ID}`);
    await ctx.sleep(700 + Math.floor(Math.random() * 300));
  }

  const count = (await ctx.evaluate(
    `document.querySelectorAll(${JSON.stringify(CARD_SELECTOR)}).length`,
  )) as number;
  log(`[linkedin] page ${pageNum}: ${count} job cards after scroll`);

  if (count === 0) {
    const snippet = (await ctx.evaluate(
      `(document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim().slice(0, 280)`,
    )) as string;
    log(`[linkedin]   page snippet: "${snippet}"`);
    return;
  }

  // SDUI cards carry the job id in an ancestor's componentkey, so one evaluate
  // walking up from each dismiss button replaces the per-card clicks.
  const extracted = (await ctx.evaluate(`(() => {
    const btns = [...document.querySelectorAll('[aria-label^="Dismiss "][aria-label$=" job"]')];
    const debugSamples = [];
    const ids = btns.flatMap(btn => {
      // Walk up ancestors looking for componentkey="job-card-component-ref-<ID>"
      let el = btn;
      while (el && el !== document.body) {
        const ck = el.getAttribute('componentkey') ?? '';
        const m = ck.match(/job-card-component-ref-(\\d+)/);
        if (m) return [m[1]];
        el = el.parentElement;
      }
      if (debugSamples.length < 2) debugSamples.push(btn.parentElement?.outerHTML?.slice(0, 300) ?? '');
      return [];
    });
    return { ids, debugSamples };
  })()`)) as { ids: string[]; debugSamples: string[] };

  const ids = Array.isArray(extracted?.ids) ? extracted.ids : [];
  for (const id of ids) jobIds.add(id);
  log(`[linkedin] page ${pageNum}: collected ${ids.length} job ids from ${count} cards`);
  if (ids.length === 0 && extracted?.debugSamples?.length) {
    for (const sample of extracted.debugSamples) log(`[linkedin]   card HTML sample: ${sample}`);
  }
}

// LinkedIn renders these as `<button aria-label="Page N">` under the results.
// False when the button is missing or already current.
async function clickPage(ctx: ExtractContext, pageNum: number): Promise<boolean> {
  const sel = `button[aria-label="Page ${pageNum}"]`;
  // Pagination only appears after the list renders and scrolls, so poll briefly
  // rather than bailing on a slow connection.
  const ready = await ctx.waitFor(sel, 3000);
  if (!ready) {
    log(`[linkedin] pagination: "Page ${pageNum}" button not found`);
    return false;
  }
  // Scroll the button into view so humanClick can curve onto it.
  await ctx.evaluate(
    `document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({block:'center'})`,
  );
  await ctx.sleep(400);
  const clicked = await ctx.humanClick(sel);
  if (!clicked) {
    await ctx.evaluate(`document.querySelector(${JSON.stringify(sel)})?.click()`);
  }
  // The URL gains a `start=` param and the cards swap, but `currentJobId` isn't
  // a reliable signal for it — sleep through the site's network idle window.
  await ctx.sleep(2500);
  return true;
}

async function interactiveExtract(ctx: ExtractContext): Promise<string[]> {
  const jobIds = new Set<string>();
  await harvestVisibleListing(ctx, 1, jobIds);

  // ~25 jobs per page, so a second page roughly doubles a recent search.
  if (await clickPage(ctx, 2)) {
    await harvestVisibleListing(ctx, 2, jobIds);
  }

  log(`[linkedin] total collected: ${jobIds.size} job ids across 2 pages`);
  return [...jobIds].map((id) => `https://www.linkedin.com/jobs/view/${id}/`);
}

function shouldSkipDetail(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  $('script,style,noscript,svg').remove();
  // Adjacent inline elements ship no whitespace, so cheerio's text() glues
  // siblings ("100 applicantsNo response") and breaks word-boundary regexes.
  $('*').each((_, el) => {
    $(el).append(' ');
  });
  const pageText = ($.root().text() ?? '').replace(/\s+/g, ' ').trim();

  const reason = skipReasonOf(pageText);
  if (reason) log(`[linkedin]   detail filter: skipping (${reason})`);
  return reason ?? null;
}

// The shared list, plus the two containers only a hydrated page has. Scoping rule in CLAUDE.md.
const DESCRIPTION_SELECTORS = [
  ABOUT_THE_JOB_SELECTOR,
  DESCRIPTION_TEXT_BOX_SELECTOR,
  '#workspace',
  '[data-testid="lazy-column"]',
  ...DESCRIPTION_FALLBACK_SELECTORS,
];

function parseDetailPage(
  html: string,
  url = '',
): { title?: string; company?: string; date?: string; description?: string } {
  // An ISO date, unaffected by "Reposted" text — which dates the refresh, not
  // the opening of the role.
  const generic = parseDetailPageGeneric(html);

  const $ = cheerio.load(html);

  // The header's first /company/ link. Its text can trail a follower count
  // ("Stripe100,875 followers").
  const companyLink = $('a[href*="/company/"]').first();
  const companyRaw = companyLink.text().replace(/\s+/g, ' ').trim();
  // <title> is server-rendered, so it survives a network-idle timeout the
  // JS-injected JSON-LD may not. og:title carries the same string.
  const titleTag =
    $('title').first().text().trim() ||
    $('meta[property="og:title"]').attr('content')?.trim() ||
    '';
  const titleParts = titleTag.split(' | ');
  // Three shapes, all ending in a LinkedIn trailer — see CLAUDE.md.
  // Pinned by linkedin.test.ts.
  const trailer = titleParts[titleParts.length - 1]?.trim().toLowerCase();
  const isLinkedInTitle = trailer === 'linkedin' || trailer === 'linkedin jobs';
  let companyFromTitle: string | undefined;
  let titleFromTag: string | undefined;
  if (isLinkedInTitle && titleParts.length >= 3) {
    titleFromTag = titleParts[0]!.trim() || undefined;
    companyFromTitle = titleParts[titleParts.length - 2]!.trim() || undefined;
  } else if (isLinkedInTitle && titleParts.length === 2) {
    const head = titleParts[0]!.trim();
    const hiringMatch = head.match(/^(.+?)\s+hiring\s+(.+?)(?:\s+in\s+.+)?$/i);
    // The guest form trails an em- or en-dashed location; drop it before
    // splitting on " at ", so a location containing " at " can't win.
    const atMatch = head.replace(/\s+[—–]\s+.*$/, '').match(/^(.+?)\s+at\s+(.+)$/i);
    if (hiringMatch) {
      companyFromTitle = hiringMatch[1].trim();
      titleFromTag = hiringMatch[2].trim();
    } else if (atMatch) {
      titleFromTag = atMatch[1].trim();
      companyFromTitle = atMatch[2].trim();
    }
  }

  // A platform's posting (Jobgether, Wiraa, TalentHop) has no company link and none in <title>,
  // but the page still names the poster in its hiring line: 422 of 573 such rows on 2026-10-09.
  const companyFromHiringLine = $('body')
    .text()
    .match(/See who (.+?) has hired for this role/)?.[1]
    ?.trim();
  const company: string | undefined =
    (generic.company &&
      companyRaw &&
      companyRaw.replace(/\s*\d[\d,]*\s+followers?.*$/i, '').trim()) ||
    guestHeaderCompany($) ||
    companyFromTitle ||
    companyFromHiringLine;

  // JSON-LD is present only on the canonical URL (see CLAUDE.md), so generic.*
  // is empty for a bare-id URL and the selector fallbacks stay.
  const description =
    generic.description ?? extractDescription(html, DESCRIPTION_SELECTORS) ?? undefined;

  const title = generic.title || titleFromTag;
  if (generic.date) return { ...generic, title, company, description };
  return { title, date: postedDateOf($, url), company, description };
}

// The guest header names the company in its first flavor span, linked or not and in the page's
// language; <title> misses a company with no LinkedIn page under a localised trailer.
function guestHeaderCompany($: cheerio.CheerioAPI): string | undefined {
  const name = $('.topcard__flavor-row .topcard__flavor')
    .not('.topcard__flavor--bullet, .topcard__flavor--metadata')
    .first()
    .text()
    .replace(/\s+/g, ' ')
    .trim();
  return name || undefined;
}

// The card links a slug URL ("/jobs/view/frontend-developer-4477238009"), the id at its end.
const JOB_ID_IN_VIEW_URL = /\/jobs\/view\/(?:[^/?#]*-)?(\d+)/;

function postedDateOf($: cheerio.CheerioAPI, url: string): string | undefined {
  const jobId = url.match(JOB_ID_IN_VIEW_URL)?.[1];
  if (!jobId) return undefined;

  // Scoped to this job's anchor, or the date comes off a sidebar card. Both
  // "Posted N ago" and bare "3 weeks ago" forms count.
  let date: string | undefined;
  const card = $(`a[href*="${jobId}"]`).first();
  if (card.length) {
    card.find('span').each((_, el) => {
      if (date) return;
      const txt = $(el).text().trim();
      if (isPostedDate(txt)) date = txt;
    });
  }

  // A standalone detail page has no /jobs/view/<id>/ anchor at all.
  if (!date) {
    $('span').each((_, el) => {
      if (date) return;
      const txt = $(el).text().trim();
      if (isRelativeDate(txt)) date = txt;
    });
  }
  return date;
}

// The description's own text blocks, in parseDetailPage's order; the hydrated containers
// (#workspace, lazy-column) wrap the header too, so they cannot bound the badge scan.
const DESCRIPTION_TEXT_SELECTORS = [
  ABOUT_THE_JOB_SELECTOR,
  DESCRIPTION_TEXT_BOX_SELECTOR,
  ...DESCRIPTION_FALLBACK_SELECTORS,
];

/**
 * The leaves above the description, where the header's badge sits. Below it are other postings:
 * a guest page's "similar jobs" titled "REMOTE - Engineer II" read as this posting's arrangement
 * (job 4493291685, 2026-11-22). A page with no description is scanned whole.
 */
function leavesAboveDescription($: cheerio.CheerioAPI) {
  const leaves = $('span, li');
  const description = DESCRIPTION_TEXT_SELECTORS.map((sel) => $(sel).first()[0]).find(Boolean);
  if (!description) return leaves;
  // $('*') lists elements in document order.
  const order = new Map(
    $('*')
      .toArray()
      .map((el, i) => [el, i]),
  );
  const cut = order.get(description) ?? Infinity;
  return leaves.filter((_, el) => (order.get(el) ?? Infinity) < cut);
}

// The badge is a leaf span/li whose whole text is the work type; no stable
// selector reaches it on SDUI pages. Never parseWorkTypesGeneric — see CLAUDE.md.
function parseWorkTypes(html: string): WorkType[] {
  if (!html) return [];
  const $ = cheerio.load(html);

  let found: WorkType | null = null;

  // Try stable SDUI data attributes / classic selectors first.
  for (const sel of [
    '[data-sdui-component*="workplaceType"]',
    '[data-sdui-component*="jobInsight"]',
    '.job-details-jobs-unified-top-card__job-insight',
    '.jobs-unified-top-card__workplace-type',
  ]) {
    if (found) break;
    $(sel).each((_, el) => {
      if (found) return false;
      $(el)
        .find('li, span')
        .addBack()
        .each((_, child) => {
          if (found) return false;
          const r = workTypeOfBadge($(child).clone().children().remove().end().text());
          if (r) found = r;
        });
    });
  }
  if (found) return [found];

  // Hashed-class fallback: scan the header's spans and lis for an exact badge match.
  leavesAboveDescription($).each((_, el) => {
    if (found) return false;
    const r = workTypeOfBadge($(el).clone().children().remove().end().text());
    if (r) found = r;
  });

  return found ? workTypesOf(found) : parseWorkTypesJsonLd(html);
}

// Under hashed SDUI classes the header is still a <p> whose own text node holds
// the · separator, location first and date second. Class selectors cover the rest.
function parseLocation(html: string): string | null {
  const $ = cheerio.load(html);

  // SDUI layout: find the <p> with · separator, return first non-date span.
  let sdui: string | null = null;
  $('p').each((_, el) => {
    if (sdui) return false;
    const ownText = $(el).clone().children().remove().end().text();
    if (!ownText.includes('·')) return;
    $(el)
      .find('span')
      .each((_, span) => {
        const txt = $(span).text().trim();
        if (txt && !isPostedDate(txt)) {
          sdui = txt.slice(0, 200);
          return false;
        }
      });
  });
  if (sdui) return sdui;

  const selectors = [
    '.job-details-jobs-unified-top-card__bullet',
    '.job-details-jobs-unified-top-card__primary-description-container',
    '.topcard__flavor--bullet',
    '.topcard__flavor.topcard__flavor--bullet',
  ];
  for (const sel of selectors) {
    const txt = $(sel).first().text().trim();
    if (txt) return txt.slice(0, 200);
  }
  return parseLocationGeneric(html);
}

/**
 * Chrome renders before the description hydrates, so without this wait extraction
 * returns ~1300 chars of UI labels. Polls <main> for 12s, then proceeds.
 */
async function waitForDetailContent(
  evaluate: (expression: string) => Promise<unknown>,
): Promise<void> {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    // Same guest sign-in modal as the list; dismiss it every poll.
    await evaluate(DISMISS_AUTH_MODAL_JS);
    const len = await evaluate(`(document.querySelector('main')?.textContent || '').length`);
    if (typeof len === 'number' && len > 2000) {
      // click show more btn
      await evaluate(`
        const btn = [...document.querySelectorAll('button')]
                      .find(btn => (/^(.{0,5})?more$/gis)
                      .test(btn.textContent.trim().toLowerCase())
          )
        if (btn) {
          btn?.click?.();
        }
    `);
      await evaluate(DISMISS_AUTH_MODAL_JS);
      await new Promise((r) => setTimeout(r, 100));
      return;
    }

    await new Promise((r) => setTimeout(r, 200));
  }
}

export const linkedinSearchHandler: SiteHandler = {
  name: 'linkedin-search',
  // `humanInput: true` is deliberately absent — see googleHandler.
  listSource: { kind: LIST_SOURCE.interactive, extract: interactiveExtract },
  shouldSkipDetail,
  parseDetailPage,
  parseLocation,
  parseWorkTypes,
  workTypeSkipUnknown: true,
  waitForDetailContent,
  // Same /jobs/view/ beacons as the public handler below: network-idle never
  // settles, so the wait burns its whole timeout per page for nothing.
  skipDetailNetworkIdle: true,
  maxFetchWorkers: 1,
};

// ── Public search handler (/jobs/search?...) ──────────────────────────────────
// No login. Server-rendered cards, infinite scroll instead of pagination.

/**
 * Keeps the card's own URL: only the canonical form serves a JobPosting JSON-LD,
 * so rebuilding from the id throws away the exact date. See CLAUDE.md.
 */
const JOB_ID_IN_PATH = /(\d+)\/?$/;

function canonicalJobUrl(href: string): { id: string; url: string } | null {
  const url = href.split('?')[0];
  const id = url.match(JOB_ID_IN_PATH)?.[1];
  return id ? { id, url } : null;
}

export function extractJobLinksFromHtml(html: string): string[] {
  const $ = cheerio.load(html);
  const byId = new Map<string, string>();

  $('a[href*="/jobs/view/"]').each((_, el) => {
    const link = canonicalJobUrl($(el).attr('href') ?? '');
    if (link) byId.set(link.id, link.url);
  });

  // A card whose anchor never rendered still carries its id, and a bare-id URL
  // is better than dropping the job.
  $('[data-entity-urn]').each((_, el) => {
    const id = ($(el).attr('data-entity-urn') ?? '').match(/urn:li:jobPosting:(\d+)/)?.[1];
    if (id && !byId.has(id)) byId.set(id, `https://www.linkedin.com/jobs/view/${id}/`);
  });

  return [...byId.values()];
}

async function interactiveExtractPublic(ctx: ExtractContext): Promise<string[]> {
  // Keyed by id so a job seen again across scroll passes is not duplicated.
  const jobUrls = new Map<string, string>();

  // The guest "Sign in to view more jobs" modal blocks scroll and extraction.
  const dismissModal = async () => {
    await ctx.evaluate(DISMISS_AUTH_MODAL_JS);
  };

  // Anchors first: their href is the canonical URL that carries the JSON-LD.
  const harvest = async () => {
    const found = (await ctx.evaluate(`(() => {
      const byId = new Map();
      document.querySelectorAll('a[href*="/jobs/view/"]').forEach(a => {
        const url = (a.href ?? '').split('?')[0];
        const m = url.match(/(\\d+)\\/?$/);
        if (m) byId.set(m[1], url);
      });
      document.querySelectorAll('[data-entity-urn]').forEach(el => {
        const m = (el.getAttribute('data-entity-urn') ?? '').match(/urn:li:jobPosting:(\\d+)/);
        if (m && !byId.has(m[1])) byId.set(m[1], 'https://www.linkedin.com/jobs/view/' + m[1] + '/');
      });
      return [...byId];
    })()`)) as Array<[string, string]>;
    for (const [id, url] of found) jobUrls.set(id, url);
  };

  // Appears after a few scrolls, disappears again at the sign-in wall.
  // Returns whether a visible one was clicked.
  const clickSeeMore = async (): Promise<boolean> =>
    (await ctx.evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b =>
        /see more jobs/i.test((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')));
      if (btn && btn.offsetParent !== null) { btn.click(); return true; }
      return false;
    })()`)) as boolean;

  await dismissModal();
  await harvest();

  // Waits for the batch a pass asked for instead of a fixed sleep: batches landed one
  // to two passes apart on 2026-10-14, so a fixed wait mostly waited for nothing.
  const waitForBatch = async (before: number) => {
    const capMs = rand(2500, 5000);
    for (let waited = 0; waited < capMs; ) {
      await harvest();
      if (jobUrls.size > before) return;
      const step = rand(250, 450);
      await ctx.sleep(step);
      waited += step;
    }
  };

  // Chunked because a batch needs a real scroll event near the bottom (CLAUDE.md);
  // random steps, distances and pauses so no two passes, or runs, share a rhythm.
  const TARGET = 160;
  const MAX_PASSES = 30;
  let stalls = 0;
  for (let pass = 0; pass < MAX_PASSES && jobUrls.size < TARGET; pass++) {
    const before = jobUrls.size;
    await dismissModal();
    const steps = Math.round(rand(3, 7));
    for (let step = 0; step < steps; step++) {
      await ctx.evaluate(`window.scrollBy(0, ${Math.round(rand(500, 1300))})`);
      await humanPause(ctx, 200, 0.6);
    }
    await clickSeeMore();
    await dismissModal();
    await waitForBatch(before);
    // Now and then a longer look at the list, as a reader would.
    if (Math.random() < 0.15) await humanPause(ctx, 1500, 0.5);
    log(`[linkedin-public] scroll ${pass + 1}: ${jobUrls.size} job ids`);
    // A served search has its first cards on landing; none after a pass means LinkedIn
    // bounced the guest to its homepage, where the stall wait below burned ~20 s.
    if (jobUrls.size === 0) break;
    // Batches lag a pass or two behind, so only several consecutive flat passes
    // mean the guest sign-in wall has stopped further loading.
    if (jobUrls.size === before) {
      if (++stalls >= 5) break;
    } else {
      stalls = 0;
    }
  }

  // Covers a page that loaded SSR-only, without JS hydration.
  if (jobUrls.size === 0) {
    const html = (await ctx.evaluate(`document.documentElement.outerHTML`)) as string;
    return extractJobLinksFromHtml(html);
  }

  return [...jobUrls.values()];
}

// Detail parser for /jobs/view/ID/ pages. No badge re-verification: an unhydrated
// page may not render one, and the search URL's f_WT=2 already filters remote.
export const linkedinDetailHttpHandler: SiteHandler = {
  name: 'linkedin-detail',
  requiredFields: ['description', 'location'],
  shouldSkipDetail,
  parseDetailPage,
  parseLocation,
  parseWorkTypes,
  workTypeSkipUnknown: false,
  waitForDetailContent,
  // Reached from another board's result, but it is the same /jobs/view/ page
  // whose beacons never go quiet.
  skipDetailNetworkIdle: true,
  // LinkedIn walls a kept guest session after ~10 pages and parallel tabs within
  // seconds (measured 2026-10-14).
  clearSessionBeforeFetch: true,
  maxFetchWorkers: 1,
};

// A throttled guest is also bounced to the bare homepage, which has no job links and
// read as a broken handler (about 1 search in 4 from 2026-10-12).
function isGuestWall(currentUrl: string): boolean {
  try {
    const { pathname } = new URL(currentUrl);
    return pathname === '/' || pathname.startsWith('/authwall') || pathname.startsWith('/login');
  } catch {
    return false;
  }
}

export const linkedinPublicSearchHandler: SiteHandler = {
  name: 'linkedin-public-search',
  // Guest pages are server-rendered, but bulk unauthenticated fetches get
  // throttled into empty bodies — the browser is not. See CLAUDE.md.
  isAuthRedirect: isGuestWall,
  // The guest rate limit walls one request and clears on the next (2026-10-14, 0 of 13 searches
  // walled on demand against 8 of 24 runs), so a walled search is tried again before the run gives up.
  listWallRetryDelaysMs: [5000, 10_000, 30_000],
  // Trial from 2026-10-14: the main browser's guest searches were bounced home about 1 in 4.
  useSearchBrowser: true,
  // Parallel guest tabs draw a wall within seconds: three searches started together on
  // 2026-10-18 and the first was walled a second later.
  serialEntries: true,
  listSource: { kind: LIST_SOURCE.interactive, extract: interactiveExtractPublic },
  shouldSkipDetail,
  parseDetailPage,
  parseLocation,
  parseWorkTypes,
  workTypeSkipUnknown: true,
  waitForDetailContent,
  // The description is there ~1s after load, but tracking beacons and lazy
  // media keep firing for ~13s, so network-idle costs ~18s per page for nothing.
  skipDetailNetworkIdle: true,
  // An un-wiped guest session gets fingerprinted across requests, which brings
  // intermittent errors and walls.
  clearSessionBeforeFetch: true,
  // LinkedIn serves empty/bot-blocked pages intermittently under load.
  detailFetchRetries: 2,
  maxFetchWorkers: 1,
};
