/**
 * One runner per list source: each yields the links as batches and settles a
 * landing, so the scraper walks every kind of source through one loop.
 */

import * as fmt from '@postingwatch/core/log-formats';
import type { SiteConfig } from '@postingwatch/core/types';
import type { BotWall } from './anti-bot/bot-bypass.js';
import { LIST_SOURCE, type ListSource, type SiteHandler } from './handlers/types.js';
// Through browser.js, the seam the unit tests mock.
import { extractPageContent } from './browser.js';
import type { PageContent } from './list-page.js';
import type { FetchResult } from './types.js';

/** Job URLs to claim, beside the raw list they were read from (for the debug log). */
export interface ListBatch {
  urls: string[];
  listed: string[];
}

export interface ListLanding {
  landedUrl: string;
  /** Returned instead of walking details, as long as nothing was dispatched: a wall, an empty load, a quiet feed. */
  earlyResult: FetchResult | null;
}

export interface ListRun {
  batches: AsyncIterable<ListBatch>;
  /** Settled once the source has landed; after the last batch for a streaming one. */
  landing: Promise<ListLanding>;
}

/** The blocked-page verdict, owned by the scraper; `isTrusted` when the handler vouched for its links. */
export type PageVerdict = (
  content: { currentUrl: string; text: string; wall: BotWall | null },
  isTrusted: boolean,
) => FetchResult | null;

export interface ListRunInput {
  site: SiteConfig;
  handler: SiteHandler;
  navUrl: string;
  verdict: PageVerdict;
}

type Settle = (landing: ListLanding) => void;
type Runner = (input: ListRunInput, settle: Settle) => AsyncIterable<ListBatch>;

class AsyncQueue<T> {
  private buf: T[] = [];
  private waiting: Array<() => void> = [];
  private done = false;

  push(item: T): void {
    this.buf.push(item);
    this.waiting.shift()?.();
  }

  close(): void {
    this.done = true;
    for (const wake of this.waiting) wake();
    this.waiting = [];
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    while (true) {
      while (this.buf.length > 0) yield this.buf.shift()!;
      if (this.done) return;
      await new Promise<void>((r) => this.waiting.push(r));
    }
  }
}

const navigate = (
  { site, handler, navUrl }: ListRunInput,
  onLinks?: (urls: string[]) => void,
): Promise<PageContent> => extractPageContent(navUrl, site.selector, site.waitMs, handler, onLinks);

function logLanded(content: PageContent): void {
  fmt.scraperLanded.log({
    currentUrl: content.currentUrl,
    chars: content.text.length,
    links: content.links.length,
  });
}

/** A page read in one go: a wall or an empty load ends the site before any link is claimed. */
function landingOf(input: ListRunInput, content: PageContent, isTrusted: boolean): ListLanding {
  logLanded(content);
  const landedUrl = content.currentUrl;
  const blocked = input.verdict(content, isTrusted);
  if (blocked) return { landedUrl, earlyResult: blocked };
  if (!content.text) {
    return {
      landedUrl,
      earlyResult: { site: input.site, submitted: 0, error: 'Empty page content' },
    };
  }
  return { landedUrl, earlyResult: null };
}

async function* pageBatches(input: ListRunInput, settle: Settle): AsyncGenerator<ListBatch> {
  let content = await navigate(input);
  // A page drawn by a script that stalled past the network wait reads empty (whoishiring.io,
  // 2026-10-15), and a second load asks for that script afresh.
  if (!content.text) {
    fmt.scraperListReloadEmpty.log({ url: input.navUrl });
    content = await navigate(input);
  }
  const landing = landingOf(input, content, false);
  settle(landing);
  if (landing.earlyResult) return;
  yield {
    urls: input.handler.parseListPageLinks?.(content.html, content.currentUrl) ?? [],
    listed: content.links,
  };
}

async function* interactiveBatches(input: ListRunInput, settle: Settle): AsyncGenerator<ListBatch> {
  const content = await navigate(input);
  // The handler's own links stand even on a blocked landing: the page is just
  // wherever the sweep stopped, often a wall hit after earlier boards answered.
  const landing = landingOf(input, content, content.links.length > 0);
  settle(landing);
  if (landing.earlyResult) return;
  yield { urls: content.links, listed: content.links };
}

/**
 * Links arrive page by page through ctx.emitLinks while the sweep runs on, so
 * the landing is judged only once it ends; the verdict matters only if nothing
 * was dispatched, which the scraper knows and this runner does not.
 */
async function* streamingBatches(input: ListRunInput, settle: Settle): AsyncGenerator<ListBatch> {
  const queue = new AsyncQueue<string[]>();
  const contentPromise = navigate(input, (batch) => queue.push(batch));
  // Success or failure, so the consumer's `for await` terminates.
  void contentPromise.then(
    () => queue.close(),
    () => queue.close(),
  );
  for await (const urls of queue) yield { urls, listed: [] };
  // A sweep failure rejects here, after its batches were walked.
  const content = await contentPromise;
  logLanded(content);
  settle({
    landedUrl: content.currentUrl,
    earlyResult: input.verdict(content, content.links.length > 0),
  });
}

async function* feedBatches(input: ListRunInput, settle: Settle): AsyncGenerator<ListBatch> {
  const source = input.handler.listSource as Extract<ListSource, { kind: 'feed' }>;
  const urls = await source.fetchLinks(input.navUrl);
  fmt.scraperLanded.log({ currentUrl: input.navUrl, chars: 0, links: urls.length });
  // Not a broken parser: most feed runs find nothing new. A result without
  // linkStats leaves site health alone, the same as a status-only site.
  const isQuiet = urls.length === 0;
  settle({
    landedUrl: input.navUrl,
    earlyResult: isQuiet ? { site: input.site, submitted: 0, landedUrl: input.navUrl } : null,
  });
  if (isQuiet) return;
  yield { urls, listed: urls };
}

const interactiveRunner = (source: Extract<ListSource, { kind: 'interactive' }>): Runner =>
  source.isStreaming ? streamingBatches : interactiveBatches;

const RUNNER_OF: {
  [K in ListSource['kind']]: (source: Extract<ListSource, { kind: K }>) => Runner;
} = {
  [LIST_SOURCE.page]: () => pageBatches,
  [LIST_SOURCE.interactive]: interactiveRunner,
  [LIST_SOURCE.feed]: () => feedBatches,
};

const runnerOf = (source: ListSource): Runner =>
  (RUNNER_OF[source.kind] as (s: ListSource) => Runner)(source);

/** Starts nothing until the batches are iterated. */
export function runListSource(source: ListSource, input: ListRunInput): ListRun {
  let settle: Settle = () => {};
  const landing = new Promise<ListLanding>((resolve) => {
    settle = resolve;
  });
  return { batches: runnerOf(source)(input, (l) => settle(l)), landing };
}
