import { canonicalUrl, fileLinkExtension, matchesBlacklistedUrl } from '@postingwatch/core/url';
import { config } from '@postingwatch/core/config';
import { unwrapApplyForm } from './handlers/apply-form.js';
import { icimsPostingPage } from './handlers/icims.js';
import { workablePostingPage } from './handlers/workable.js';

/** What a listed link is once read as its posting: the page to claim and the key the store records it under. */
export type PostingLink =
  | { kind: 'posting'; url: string; posting: string; key: string }
  | { kind: 'blacklisted'; url: string; posting: string; entry: string }
  | { kind: 'file'; url: string; posting: string; extension: string };

/**
 * One reading of a listed link for every consumer: the scraper's claim and the Google sweep's
 * known-link check must agree, or a form link the store already holds as its posting reads as new.
 */
export function readPostingLink(url: string): PostingLink {
  const posting = unwrapApplyForm(icimsPostingPage(workablePostingPage(url)));
  const entry = matchesBlacklistedUrl(posting, config.blacklistedUrls);
  if (entry) return { kind: 'blacklisted', url, posting, entry };
  const extension = fileLinkExtension(posting);
  if (extension) return { kind: 'file', url, posting, extension };
  return { kind: 'posting', url, posting, key: canonicalUrl(posting) };
}
