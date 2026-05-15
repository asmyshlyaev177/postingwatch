import * as cheerio from 'cheerio';
import type { SiteHandler } from './types.js';

/**
 * Builtin.com renders one of two apply CTAs in the sticky bar: an "Apply"
 * button for eligible jobs, or a disabled button with aria-label="Not Eligible"
 * for jobs whose location/visa requirements the viewer fails. We drop the
 * latter so the LLM never sees them.
 *
 * Matching the aria-label attribute (rather than visible text) avoids false
 * positives from descriptions that happen to mention "not eligible". The
 * server ships the button inside an Alpine <template x-if>; live DOM has it
 * cloned out, so we don't scope to a parent selector (template contents
 * aren't reachable via .find() in cheerio).
 */
function shouldSkipDetail(html: string): boolean {
  if (!html) return false;
  const $ = cheerio.load(html);
  if ($('[aria-label="Not Eligible"]').length > 0) {
    console.log('[builtin]   detail filter: skipping (aria-label="Not Eligible")');
    return true;
  }
  return false;
}

export const builtinHandler: SiteHandler = {
  shouldSkipDetail,
};
