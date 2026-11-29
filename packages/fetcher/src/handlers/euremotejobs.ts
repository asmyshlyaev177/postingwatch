import * as cheerio from 'cheerio';
import { config } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { searchQueries } from '@postingwatch/core/search-match';
import { stripNoise } from './html-utils.js';
import { parseDetailPageGeneric, extractDescription } from './detail-page.js';
import type { SiteHandler, ExtractContext } from './types.js';

// The board has no query in its URL, so the first search is typed into its filter.
const FALLBACK_KEYWORD = 'React';
const searchKeyword = (): string =>
  searchQueries(config.googleSearchKeywords, config.googleSearchMatch)[0] ?? FALLBACK_KEYWORD;
const LANGUAGE_VALUE = 'english';

const KEYWORD_INPUT = '#erj-keyword-input';
const LANGUAGE_BUTTON = '#btn-language';
const SEARCH_BUTTON = '#erj-search-btn';
const RESULT_LINK = 'a.job-card-link';
const LANGUAGE_CHECKBOX = `input.erj-filter[value="${LANGUAGE_VALUE}"]`;
const LOAD_MORE_BUTTON = '#load-more-jobs';

async function applyFilters(ctx: ExtractContext): Promise<void> {
  // Wait for the filter UI to hydrate (it's added by JS after page load).
  const ready = await ctx.waitFor(KEYWORD_INPUT, 10_000);
  if (!ready) {
    log('[euremotejobs] keyword input did not appear', 'warn');
    return;
  }

  await ctx.type(KEYWORD_INPUT, searchKeyword());

  // Open the Language filter panel, then tick the language checkbox.
  await ctx.click(LANGUAGE_BUTTON);
  const panelReady = await ctx.waitFor(LANGUAGE_CHECKBOX, 5_000);
  if (!panelReady) {
    log('[euremotejobs] language checkbox not found', 'warn');
  } else {
    await ctx.click(LANGUAGE_CHECKBOX);
  }

  await ctx.click(SEARCH_BUTTON);

  // Results are rendered via AJAX into .job-listings-container — wait for the
  // first card to appear before we let the scraper snapshot the HTML.
  const hasResults = await ctx.waitFor(RESULT_LINK, 10_000);
  log(`[euremotejobs] filters applied — results=${hasResults}`);
  // Small settle so all cards in the response are rendered, not just the first.
  await ctx.sleep(ctx.waitMs);

  // One "Load More Jobs" click to pull the next page of cards (button appends
  // a second AJAX batch into the same container).
  const moreReady = await ctx.waitFor(LOAD_MORE_BUTTON, 3_000);
  if (moreReady) {
    await ctx.click(LOAD_MORE_BUTTON);
    await ctx.sleep(ctx.waitMs);
  }
}

function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const urls = new Set<string>();
  $('a.job-card-link').each((_, el) => {
    const href = $(el).attr('href');
    if (href && /\/job\/[^/]+\/?$/.test(href)) urls.add(href);
  });
  return [...urls];
}

// Euremotejobs tags each posting with a region in <span class="location"> —
// values look like "Europe", "EMEA", "Worldwide", "Europe, UK".
function parseLocation(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  stripNoise($);
  const txt = $('.location').first().text().replace(/\s+/g, ' ').trim();
  return txt ? txt.slice(0, 200) : null;
}

function parseDetailPage(html: string): { date?: string; description?: string } {
  const generic = parseDetailPageGeneric(html);
  return {
    ...generic,
    description: extractDescription(html, ['[role="main"]']) ?? undefined,
  };
}

export const euremotejobsHandler: SiteHandler = {
  name: 'euremotejobs',
  requiredFields: ['company', 'posted', 'description', 'location'],
  // Its Cloudflare rate limit answered three tabs at once with HTTP 429 from the fourth posting on
  // (2026-11-18, 11-29), and a 429 block drops the posting for good.
  maxFetchWorkers: 1,
  applyFilters,
  parseListPageLinks,
  parseDetailPage,
  parseLocation,
};
