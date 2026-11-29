import * as cheerio from 'cheerio';
import { config } from '@postingwatch/core/config';
import { channelLine, channelOf } from '@postingwatch/core/telegram-channels';
import { matchesBlacklistedUrl } from '@postingwatch/core/url';
import { descriptionMarkdown } from './detail-page.js';
import { DETAIL_SOURCE, LIST_SOURCE, type CachedPosting, type SiteHandler } from './types.js';

/**
 * A public Telegram channel, read through its web preview (`t.me/s/<channel>`): server-rendered,
 * keyless and unwalled, 20 messages a page. Every message with text is a posting; the gates decide.
 */

const LIST_TIMEOUT_MS = 30_000;
// 100 messages: a busy channel posted 20 in 16 days (2026-11-27), so the age window ends it first.
const MAX_PAGES = 5;
const DAY_MS = 86_400_000;

export interface ChannelMessage {
  /** `https://t.me/<channel>/<id>`, the message's own link. */
  url: string;
  id: number;
  posted?: string;
  /** The message text's HTML; empty for a photo or file without a caption. */
  html: string;
  /** Visible text, a line per `<br>`. */
  text: string;
  /** The link preview's title and description: the linked page's own words for the role. */
  preview: string[];
  /** The channel or person the message was forwarded from, as its t.me link. */
  forwardedFrom?: string;
}

export interface ChannelPage {
  title: string;
  subscribers: number | null;
  /** Oldest first, as the page lists them. */
  messages: ChannelMessage[];
}

const COUNT_SUFFIX: Record<string, number> = { K: 1e3, M: 1e6 };

// The preview writes "11K", "1.2M" or "906".
function parseCount(raw: string): number | null {
  const m = /^([\d.]+)\s*([KM]?)$/i.exec(raw.trim());
  return m ? Math.round(Number(m[1]) * (COUNT_SUFFIX[m[2].toUpperCase()] ?? 1)) : null;
}

function visibleText($: cheerio.CheerioAPI, el: cheerio.Cheerio<never>): string {
  const copy = el.clone();
  copy.find('br').replaceWith('\n');
  return $(copy).text().trim();
}

function messageOf($: cheerio.CheerioAPI, el: cheerio.Cheerio<never>): ChannelMessage | null {
  const post = /^(\w+)\/(\d+)$/.exec(el.attr('data-post') ?? '');
  if (!post) return null;
  const body = el.find('.tgme_widget_message_bubble > .tgme_widget_message_text').first();
  // Hashtag links are relative searches of the channel (`?q=%23react`); only their words matter.
  body.find('a[href^="?"]').each((_, a) => void $(a).replaceWith($(a).text()));
  const preview = el.find('.tgme_widget_message_link_preview');
  const previewLines = ['.link_preview_title', '.link_preview_description']
    .map((selector) => preview.find(selector).first().text().trim())
    .filter(Boolean);
  return {
    url: `https://t.me/${post[1]}/${post[2]}`,
    id: Number(post[2]),
    posted: el.find('.tgme_widget_message_date time').attr('datetime'),
    html: body.html() ?? '',
    text: visibleText($, body as cheerio.Cheerio<never>),
    preview: previewLines,
    forwardedFrom: el.find('.tgme_widget_message_forwarded_from_name').attr('href'),
  };
}

/** Null when the page is not a channel's preview: a group, a private channel, or no such name. */
export function parseChannelPage(html: string): ChannelPage | null {
  const $ = cheerio.load(html);
  if ($('.tgme_channel_history').length === 0) return null;
  const subscribers = $('.tgme_channel_info_counter')
    .filter((_, c) => $(c).find('.counter_type').text().trim().startsWith('subscriber'))
    .find('.counter_value')
    .text();
  return {
    title: $('.tgme_channel_info_header_title').first().text().trim(),
    subscribers: parseCount(subscribers),
    messages: $('.tgme_widget_message[data-post]')
      .toArray()
      .flatMap((el) => messageOf($, $(el) as cheerio.Cheerio<never>) ?? []),
  };
}

/** One page of the channel's preview, newest first; `before` pages back past a message id. */
export async function fetchChannelPage(channel: string, before?: number): Promise<ChannelPage> {
  const url = new URL(channelLine(channel));
  if (before !== undefined) url.searchParams.set('before', String(before));
  const res = await fetch(url, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`telegram: t.me answered ${res.status} for ${channel}`);
  const page = parseChannelPage(await res.text());
  if (!page) throw new Error(`telegram: ${channel} has no public web preview`);
  return page;
}

const withPreview = (body: string, preview: string[]): string => [body, ...preview].join('\n\n');

function postingOf(message: ChannelMessage): CachedPosting | null {
  if (!message.text) return null;
  const posting: CachedPosting = {
    text: withPreview(message.text, message.preview),
    description: withPreview(descriptionMarkdown(message.html), message.preview),
  };
  if (message.posted) posting.posted = message.posted;
  return posting;
}

// A message with no date is kept: silence is not evidence that it is stale.
const isWithin = (message: ChannelMessage, cutoff: number): boolean =>
  !message.posted || Date.parse(message.posted) >= cutoff;

/** Postings by URL, per job-site line, so a line's next fetch replaces its own and no other's. */
const postingsByLine = new Map<string, Map<string, CachedPosting>>();

async function fetchListLinks(lineUrl: string): Promise<string[]> {
  const channel = channelOf(lineUrl);
  if (!channel) throw new Error(`telegram: ${lineUrl} names no channel`);
  const cutoff = config.maxAgeDays > 0 ? Date.now() - config.maxAgeDays * DAY_MS : 0;
  const postings = new Map<string, CachedPosting>();
  let before: number | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { messages } = await fetchChannelPage(channel, before);
    const recent = messages.filter((m) => isWithin(m, cutoff));
    for (const message of recent) {
      const posting = postingOf(message);
      if (posting) postings.set(message.url, posting);
    }
    if (messages.length === 0 || recent.length < messages.length) break;
    before = Math.min(...messages.map((m) => m.id));
  }
  failOnBlacklistedMessages([...postings.keys()]);
  postingsByLine.set(lineUrl, postings);
  return [...postings.keys()];
}

// Settings written before the default spared message links list bare `t.me`, which would drop
// every message one link at a time; failing the line shows it in site health instead.
function failOnBlacklistedMessages(urls: string[]): void {
  const entry = urls.length > 0 ? matchesBlacklistedUrl(urls[0], config.blacklistedUrls) : null;
  if (entry) {
    throw new Error(
      `telegram: BLACKLISTED_URLS entry "${entry}" drops every message; replace it with the default's re: entry`,
    );
  }
}

async function readCachedPosting(url: string): Promise<CachedPosting | null> {
  for (const postings of postingsByLine.values()) {
    const posting = postings.get(url);
    if (posting) return posting;
  }
  return null;
}

// No title or company: a message has neither field, so the classifier's names call reads them.
export const telegramHandler: SiteHandler = {
  name: 'telegram',
  requiredFields: ['posted', 'description'],
  listSource: { kind: LIST_SOURCE.feed, fetchLinks: fetchListLinks },
  detailSource: { kind: DETAIL_SOURCE.cached, read: readCachedPosting },
};
