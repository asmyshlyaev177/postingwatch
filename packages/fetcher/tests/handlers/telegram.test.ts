import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '@postingwatch/core/config';
import { SETTINGS } from '@postingwatch/core/settings-registry';
import { getHandler } from '#src/handlers/index.js';
import { parseChannelPage, telegramHandler } from '#src/handlers/telegram.js';
import { DETAIL_SOURCE, LIST_SOURCE } from '#src/handlers/types.js';
import type { DetailSource, ListSource } from '#src/handlers/types.js';

// A channel preview built on t.me/s markup (2026-11-27), mock names: 101 is old, 102 a posting with
// an apply link, hashtags and a link preview, 103 a photo without a caption, 104 a Russian posting.
const PAGE = fs.readFileSync(
  path.join(import.meta.dirname, '../fixtures/telegram-channel.html'),
  'utf8',
);
const EMPTY_PAGE = '<main><section class="tgme_channel_history"></section></main>';
const LINE = 'https://t.me/s/cobalt_heron_jobs';
const NOW = new Date('2026-11-27T12:00:00Z');

const feed = telegramHandler.listSource as Extract<ListSource, { kind: typeof LIST_SOURCE.feed }>;
const cache = telegramHandler.detailSource as Extract<
  DetailSource,
  { kind: typeof DETAIL_SOURCE.cached }
>;

const answering = (...bodies: Array<[string, number?]>) => {
  const stub = vi.fn(async (_url: URL | string) => {
    const [body, status] = bodies.shift() ?? [EMPTY_PAGE];
    return new Response(body, { status: status ?? 200 });
  });
  vi.stubGlobal('fetch', stub);
  return stub;
};
const askedUrls = (stub: ReturnType<typeof answering>) =>
  stub.mock.calls.map(([url]) => String(url));

const saved = { maxAgeDays: config.maxAgeDays, blacklistedUrls: config.blacklistedUrls };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  Object.assign(config, { maxAgeDays: 3, blacklistedUrls: SETTINGS.blacklistedUrls.default });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.assign(config, saved);
});

describe('telegram, read through the channel web preview', () => {
  it('owns a channel preview and its messages, and no other t.me link', () => {
    expect(getHandler(LINE).name).toBe('telegram');
    expect(getHandler('https://t.me/cobalt_heron_jobs/102').name).toBe('telegram');
    expect(getHandler('https://t.me/joinchat/AbCdEf123').name).not.toBe('telegram');
    expect(getHandler(`https://example.com/?u=${encodeURIComponent(LINE)}`).name).not.toBe(
      'telegram',
    );
  });

  it('lists the messages with text inside the age window, as their t.me links', async () => {
    const stub = answering([PAGE]);
    const links = await feed.fetchLinks(LINE);
    expect(links).toEqual([
      'https://t.me/cobalt_heron_jobs/102',
      'https://t.me/cobalt_heron_jobs/104',
    ]);
    // Message 101 is past the window, so nothing older is asked for.
    expect(askedUrls(stub)).toEqual([LINE]);
  });

  it('pages back past the oldest message while a whole page is inside the window', async () => {
    config.maxAgeDays = 365;
    const stub = answering([PAGE], [EMPTY_PAGE]);
    const links = await feed.fetchLinks(LINE);
    expect(links).toContain('https://t.me/cobalt_heron_jobs/101');
    expect(askedUrls(stub)).toEqual([LINE, `${LINE}?before=101`]);
  });

  it('hands over the message text, its link preview and date, without the hashtag searches', async () => {
    answering([PAGE]);
    await feed.fetchLinks(LINE);
    const posting = await cache.read('https://t.me/cobalt_heron_jobs/102');
    expect(posting?.posted).toBe('2026-11-26T08:00:00+00:00');
    expect(posting?.text).toContain('Title: Senior Frontend Developer\nLocation: Germany, Sweden');
    expect(posting?.text).toContain('#frontend #react');
    expect(posting?.text).toContain('Senior Frontend Developer - Aspen Atlas');
    expect(posting?.description).toContain('**Title**: Senior Frontend Developer');
    expect(posting?.description).toContain('Aspen Atlas is a remote-first company');
    expect(posting?.description).not.toContain('?q=');
    expect(posting).not.toHaveProperty('title');
  });

  it('reads a message in any language as it stands', async () => {
    answering([PAGE]);
    await feed.fetchLinks(LINE);
    const posting = await cache.read('https://t.me/cobalt_heron_jobs/104');
    expect(posting?.text).toMatch(/^Fullstack-разработчик \(React, Node\.js\)\nУдалённо/);
  });

  it('fails the line when the name has no public preview or t.me refuses it', async () => {
    answering(['<html><title>Telegram: Contact @nobody_here</title></html>']);
    await expect(feed.fetchLinks(LINE)).rejects.toThrow(/no public web preview/);
    answering(['', 429]);
    await expect(feed.fetchLinks(LINE)).rejects.toThrow(/429/);
  });

  it('fails the line when a blacklist entry would drop its messages, naming the entry', async () => {
    config.blacklistedUrls = ['t.me'];
    answering([PAGE]);
    await expect(feed.fetchLinks(LINE)).rejects.toThrow(/"t\.me" drops every message/);
  });

  it('reads the channel title and the subscriber count the preview abbreviates', () => {
    expect(parseChannelPage(PAGE)).toMatchObject({
      title: 'Cobalt Heron Jobs',
      subscribers: 11_000,
    });
    expect(parseChannelPage(PAGE)?.messages.at(-1)?.forwardedFrom).toBe(
      'https://t.me/basalt_anchor_it',
    );
  });
});
