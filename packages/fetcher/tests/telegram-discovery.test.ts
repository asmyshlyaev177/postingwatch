import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ChannelMessage, ChannelPage } from '#src/handlers/telegram.js';
import {
  discoverChannels,
  isWorthWatching,
  linkedChannels,
  parseLyzemChannels,
  scoreChannel,
  searchQueries,
  type ChannelReport,
  type DiscoveryProgress,
} from '#src/telegram-discovery.js';

const NOW = Date.parse('2026-11-27T12:00:00Z');
const DAY = 86_400_000;
const RULES = {
  keywords: ['react', 'typescript', 'frontend'],
  minKeywords: 2,
  allowedLanguages: ['English'],
};

const message = (id: number, daysAgo: number, text: string, html = text): ChannelMessage => ({
  url: `https://t.me/cobalt_heron_jobs/${id}`,
  id,
  posted: new Date(NOW - daysAgo * DAY).toISOString(),
  html,
  text,
  preview: [],
});
const page = (messages: ChannelMessage[]): ChannelPage => ({
  title: 'Cobalt Heron Jobs',
  subscribers: 1200,
  messages,
});
const ENGLISH_POST =
  'Senior Frontend Developer at Aspen Atlas. We are looking for an engineer for our React and ' +
  'TypeScript product; the team works fully remote across Europe with a weekly planning call.';
const COURSE_POST =
  'New lesson in our frontend course: state management in React with TypeScript, from the basics ' +
  'to custom hooks, with homework and a recorded live session for every student.';

describe('searchQueries', () => {
  it('searches each title in each allowed language, by that language word for jobs', () => {
    expect(searchQueries(['Frontend', 'Fullstack'], ['English', 'Russian'])).toEqual([
      'Frontend jobs',
      'Frontend вакансии',
      'Fullstack jobs',
      'Fullstack вакансии',
    ]);
  });

  it('searches a language it has no word for in English, once', () => {
    expect(searchQueries(['Frontend'], ['English', 'Klingon'])).toEqual(['Frontend jobs']);
    expect(searchQueries(['Frontend'], [])).toEqual(['Frontend jobs']);
  });
});

describe('parseLyzemChannels', () => {
  it('reads the result titles once each, not the menu links', () => {
    const html = `
      <a href="https://t.me/lyzemcom">Lyzem channel</a>
      <p class="search-result-title"> <a href="https://t.me/cobalt_heron_jobs"> Cobalt </a></p>
      <p class="search-result-descr"><a href="https://t.me/cobalt_heron_jobs">x</a></p>
      <p class="search-result-title">
        <a href="https://t.me/amber_badger_it"> Amber </a></p>
      <p class="search-result-title"> <a href="https://t.me/cobalt_heron_jobs"> again </a></p>`;
    expect(parseLyzemChannels(html)).toEqual(['cobalt_heron_jobs', 'amber_badger_it']);
  });
});

describe('linkedChannels', () => {
  it('collects the channels posts link or mention, not itself, invites or emails', () => {
    const posts = page([
      message(
        1,
        1,
        'Ask @basalt_anchor_hr or mail hr@aspen-atlas.com',
        'see <a href="https://t.me/amber_badger_it">x</a>',
      ),
      message(2, 1, 'More at @cobalt_heron_jobs', '<a href="https://t.me/joinchat/AbCd1">join</a>'),
    ]);
    expect(linkedChannels('cobalt_heron_jobs', posts)).toEqual([
      'amber_badger_it',
      'basalt_anchor_hr',
    ]);
  });

  it('collects the channel a post was forwarded from', () => {
    const forwarded = {
      ...message(1, 1, 'Frontend role'),
      forwardedFrom: 'https://t.me/aspen_atlas_jobs',
    };
    expect(linkedChannels('cobalt_heron_jobs', page([forwarded]))).toEqual(['aspen_atlas_jobs']);
  });
});

describe('scoreChannel', () => {
  // A course on the same stack holds the keywords too; only a posting's words tell the two apart.
  it('rates posts, and postings holding the keywords, per week over the span its page covers', () => {
    const posts = [
      message(1, 14, ENGLISH_POST),
      message(2, 7, COURSE_POST),
      message(3, 2, ENGLISH_POST),
    ];
    expect(scoreChannel('cobalt_heron_jobs', page(posts), RULES, NOW)).toMatchObject({
      lastPostDays: 2,
      postsPerWeek: 1.5,
      matchingPerWeek: 1,
      language: 'english',
      subscribers: 1200,
    });
  });

  it('counts a posting by its own language words, any allowed language', () => {
    const russian = message(
      1,
      7,
      'Ищем Frontend разработчика: React, TypeScript, зарплата по договорённости.',
    );
    const rules = { ...RULES, allowedLanguages: ['English', 'Russian'] };
    expect(scoreChannel('cobalt_heron_jobs', page([russian]), rules, NOW)?.matchingPerWeek).toBe(1);
    expect(scoreChannel('cobalt_heron_jobs', page([russian]), RULES, NOW)?.matchingPerWeek).toBe(0);
  });

  it('has nothing to rate on a page with no text post', () => {
    expect(scoreChannel('cobalt_heron_jobs', page([message(1, 1, '')]), RULES, NOW)).toBeNull();
  });
});

describe('isWorthWatching', () => {
  const report: ChannelReport = {
    channel: 'cobalt_heron_jobs',
    title: 'Cobalt Heron Jobs',
    subscribers: 1200,
    lastPostDays: 3,
    postsPerWeek: 5,
    matchingPerWeek: 1,
    language: 'english',
  };

  it('keeps a channel posting matching jobs lately, in an allowed or undetected language', () => {
    expect(isWorthWatching(report, ['English'])).toBe(true);
    expect(isWorthWatching({ ...report, language: null }, ['English'])).toBe(true);
    expect(isWorthWatching({ ...report, language: 'german' }, [])).toBe(true);
  });

  it('drops one quiet for over a month, with no matching post, or in another language', () => {
    expect(isWorthWatching({ ...report, lastPostDays: 31 }, ['English'])).toBe(false);
    expect(isWorthWatching({ ...report, matchingPerWeek: 0 }, ['English'])).toBe(false);
    expect(isWorthWatching({ ...report, language: 'german' }, ['English', 'Russian'])).toBe(false);
  });
});

describe('discoverChannels', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  type Post = { daysAgo: number; text: string; forwardedFrom?: string };
  const preview = (title: string, posts: Post[]) => `
    <div class="tgme_channel_info_header_title">${title}</div>
    <section class="tgme_channel_history">${posts
      .map(
        (p, i) => `<div class="tgme_widget_message" data-post="x/${i + 1}">
          <div class="tgme_widget_message_bubble">${
            p.forwardedFrom
              ? `<a class="tgme_widget_message_forwarded_from_name" href="https://t.me/${p.forwardedFrom}">f</a>`
              : ''
          }<div class="tgme_widget_message_text">${p.text}</div>
          <a class="tgme_widget_message_date"><time datetime="${new Date(NOW - p.daysAgo * DAY).toISOString()}"></time></a>
        </div></div>`,
      )
      .join('')}</section>`;
  const results = (...hrefs: string[]) =>
    hrefs.map((h) => `<p class="search-result-title"> <a href="${h}">x</a></p>`).join('');

  const PAGES: Record<string, string> = {
    cobalt_heron_jobs: preview('Cobalt Heron Jobs', [
      { daysAgo: 6, text: ENGLISH_POST, forwardedFrom: 'basalt_anchor_it' },
      { daysAgo: 1, text: ENGLISH_POST },
    ]),
    basalt_anchor_it: preview('Basalt Anchor IT', [{ daysAgo: 3, text: ENGLISH_POST }]),
    book_club_dev: preview('Book Club', [{ daysAgo: 2, text: COURSE_POST }]),
    // Watched, but nothing in it matches: its numbers still show, and its links are not followed.
    quiet_watched: preview('Quiet', [{ daysAgo: 2, text: 'Ask @never_read_ch about the meetup' }]),
    no_preview_ch: '<html><title>Telegram: Contact @no_preview_ch</title></html>',
  };

  const stubFetch = () => {
    const stub = vi.fn(async (input: URL | string) => {
      const url = new URL(String(input));
      if (url.hostname === 'lyzem.com') {
        const mode = url.searchParams.get('f');
        return new Response(
          mode === 'channels'
            ? results('https://t.me/cobalt_heron_jobs', 'https://t.me/no_preview_ch')
            : results('https://t.me/cobalt_heron_jobs/5', 'https://t.me/book_club_dev/9'),
        );
      }
      const page = PAGES[url.pathname.replace('/s/', '')];
      return page ? new Response(page) : new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', stub);
    return stub;
  };

  it('scores the watched channels and keeps the found ones worth watching, following their links', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    vi.setSystemTime(NOW);
    const stub = stubFetch();
    const progress: DiscoveryProgress[] = [];
    let reports: ChannelReport[] | undefined;
    void discoverChannels({
      rules: RULES,
      titles: ['Frontend'],
      watched: ['quiet_watched'],
      onProgress: (p) => progress.push(p),
    }).then((r) => (reports = r));
    // The pause between lyzem queries is a timer.
    while (!reports) await vi.advanceTimersByTimeAsync(1000);

    expect(reports.map((r) => [r.channel, r.matchingPerWeek > 0])).toEqual([
      ['cobalt_heron_jobs', true],
      ['basalt_anchor_it', true],
      ['quiet_watched', false],
    ]);
    const asked = stub.mock.calls.map(([url]) => String(url));
    expect(asked.filter((u) => u.includes('lyzem.com'))).toHaveLength(2);
    expect(asked.some((u) => u.includes('never_read_ch'))).toBe(false);
    expect(progress[0]).toEqual({ step: 'search', done: 0, total: 2 });
    expect(progress.at(-1)).toEqual({ step: 'read', done: 1, total: 1 });
  });
});
