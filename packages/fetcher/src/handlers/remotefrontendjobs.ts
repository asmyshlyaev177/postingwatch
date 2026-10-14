import * as cheerio from 'cheerio';
import { log } from '@postingwatch/core/debug';
import type { SiteHandler } from './types.js';

/**
 * The rendered pages are stubs and the anchors point at them; only the feed
 * carries the source URL the classifier needs. See CLAUDE.md.
 */
const FEED_URL = 'https://www.remotefrontendjobs.com/api/jobs';

interface FeedJob {
  link?: unknown;
}

/** Chrome renders the JSON response inside a <pre>. */
function parseListPageLinks(html: string): string[] {
  const $ = cheerio.load(html);
  const body = $('pre').text().trim() || $.root().text().trim();

  let feed: unknown;
  try {
    feed = JSON.parse(body);
  } catch {
    log(`[remotefrontendjobs] feed did not parse as JSON (${body.length} chars)`, 'warn');
    return [];
  }
  if (!Array.isArray(feed)) return [];

  const sourceUrls = (feed as FeedJob[]).flatMap((job) => {
    if (typeof job?.link !== 'string') return [];
    try {
      const { protocol, hostname } = new URL(job.link);
      if (!/^https?:$/.test(protocol)) return [];
      // A self-referencing link is the stub page, which has no description.
      return /(^|\.)remotefrontendjobs\.com$/.test(hostname) ? [] : [job.link];
    } catch {
      return [];
    }
  });

  return [...new Set(sourceUrls)];
}

export const remotefrontendjobsHandler: SiteHandler = {
  name: 'remotefrontendjobs',
  resolveUrl: () => FEED_URL,
  parseListPageLinks,
  // The feed carries every posting's full description, so the phrase heuristics
  // fire on job prose rather than on a wall.
  skipTextBlockCheck: true,
  // Postings land on jobicy, dice, cryptojobslist and euremotejobs — each needs
  // its own handler's detail-fetch profile.
  perDomainDetailFetch: true,
};
