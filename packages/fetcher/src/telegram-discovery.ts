/**
 * Finds public Telegram channels that post jobs for this search, with no Telegram account:
 * lyzem.com's search for each search title in each allowed language, then the channels the kept
 * ones link, each read through its t.me preview and scored on its posts.
 */
import { classifyLanguage } from '@postingwatch/core/language';
import { channelLine, channelOf } from '@postingwatch/core/telegram-channels';
import { findKeywords, keywordMinimum } from '@postingwatch/core/utils';
import { fetchChannelPage, type ChannelPage } from './handlers/telegram.js';

// Per language: the word a jobs channel names itself by, and words a posting holds that a course or
// a book about the same stack does not. A language missing here is searched and read in English.
const LANGUAGE_WORDS: Record<string, { jobs: string; posting: RegExp }> = {
  english: {
    jobs: 'jobs',
    posting:
      /\b(hiring|vacanc|salary|apply|requirements|responsibilities|we are looking|we're looking)/i,
  },
  russian: {
    jobs: 'вакансии',
    posting: /(вакан|зарплат|\bзп\b|требовани|обязанност|откликн|ищем)/i,
  },
  ukrainian: { jobs: 'вакансії', posting: /(вакан|зарплат|\bзп\b|вимоги|обов.язки|шукаємо)/i },
  spanish: { jobs: 'empleo', posting: /(vacante|salario|requisitos|buscamos|postula)/i },
  portuguese: { jobs: 'vagas', posting: /(vaga|salário|requisitos|procuramos|candidat)/i },
  french: { jobs: 'emploi', posting: /(poste|salaire|profil recherché|recrut|postuler)/i },
  polish: { jobs: 'praca', posting: /(oferta pracy|wynagrodzenie|wymagania|szukamy|aplikuj)/i },
};
const wordsOf = (languages: string[]) => {
  const named = languages.map((l) => LANGUAGE_WORDS[l.toLowerCase()]);
  return [LANGUAGE_WORDS.english, ...named.filter((w) => w !== undefined)];
};
const LYZEM_SEARCH = 'https://lyzem.com/search';
// The channel search matches names, the post search finds where postings appear; over 9 queries each
// kept 6 channels, 1 shared (2026-11-27), so neither covers the other.
const LYZEM_MODES = ['channels', 'messages'] as const;
type LyzemMode = (typeof LYZEM_MODES)[number];
// lyzem's largest page; its ranking is loose, and each candidate costs one preview read to screen.
const RESULTS_PER_QUERY = 100;
const LYZEM_PAUSE_MS = 2000;
const PREVIEW_CONCURRENCY = 4;
// A channel quiet for a month has stopped posting, and one with no matching post yields nothing.
const MAX_QUIET_DAYS = 30;
const DAY_MS = 86_400_000;
// Linked names are mostly recruiters: 44 of 45 had no preview (2026-11-27). A hop keeping none ends it.
const MAX_HOPS = 3;

export interface ChannelReport {
  channel: string;
  title: string;
  subscribers: number | null;
  lastPostDays: number;
  postsPerWeek: number;
  /** Posts holding MIN_KEYWORDS of the keywords and a posting's word: what would reach the model. */
  matchingPerWeek: number;
  language: string | null;
}

export interface ScoreRules {
  keywords: string[];
  minKeywords: number;
  allowedLanguages: string[];
}

export type DiscoveryProgress = { step: 'search' | 'read'; done: number; total: number };

export interface DiscoveryInput {
  rules: ScoreRules;
  /** The search titles, each searched with each allowed language's word for jobs. */
  titles: string[];
  /** Channels the job sites name: always scored, so their numbers show beside the new ones. */
  watched: string[];
  onProgress: (progress: DiscoveryProgress) => void;
}

/** One lyzem query per search title and allowed language. */
export function searchQueries(titles: string[], languages: string[]): string[] {
  const words = [...new Set(wordsOf(languages).map((w) => w.jobs))];
  return titles.flatMap((title) => words.map((word) => `${title} ${word}`));
}

/** The channels a lyzem results page lists, in its order: a post result links `t.me/<channel>/<id>`. */
export function parseLyzemChannels(html: string): string[] {
  const links = html.matchAll(/class="search-result-title">\s*<a href="([^"]+)"/g);
  return [...new Set([...links].flatMap(([, href]) => channelOf(href) ?? []))];
}

/** Channels the page's posts forward, link or mention: a jobs channel's sisters post the same kind. */
export function linkedChannels(channel: string, page: ChannelPage): string[] {
  const refs = page.messages.flatMap((m) => [
    channelOf(m.forwardedFrom ?? ''),
    ...[...m.html.matchAll(/href="([^"]+)"/g)].map(([, href]) => channelOf(href)),
    ...[...m.text.matchAll(/(?<![\w@])@(\w{5,32})/g)].map(([, name]) =>
      channelOf(`https://t.me/${name}`),
    ),
  ]);
  const self = channel.toLowerCase();
  return [...new Set(refs.flatMap((r) => (r && r.toLowerCase() !== self ? [r] : [])))];
}

const perWeek = (count: number, spanDays: number) => Math.round((count * 70) / spanDays) / 10;

/** Null for a channel with no text post; the rates are over the span its preview page covers. */
export function scoreChannel(
  channel: string,
  page: ChannelPage,
  rules: ScoreRules,
  now: number,
): ChannelReport | null {
  const posts = page.messages.filter((m) => m.text && m.posted);
  if (posts.length === 0) return null;
  const times = posts.map((m) => Date.parse(m.posted ?? ''));
  const spanDays = Math.max(1, (now - Math.min(...times)) / DAY_MS);
  const min = keywordMinimum(rules.keywords, rules.minKeywords);
  const postingWords = wordsOf(rules.allowedLanguages).map((w) => w.posting);
  const matching = posts.filter(
    (m) =>
      findKeywords(m.text, rules.keywords).length >= min &&
      postingWords.some((word) => word.test(m.text)),
  );
  const shares = classifyLanguage(posts.map((m) => m.text).join('\n'), channelLine(channel));
  return {
    channel,
    title: page.title,
    subscribers: page.subscribers,
    lastPostDays: Math.floor((now - Math.max(...times)) / DAY_MS),
    postsPerWeek: perWeek(posts.length, spanDays),
    matchingPerWeek: perWeek(matching.length, spanDays),
    language: shares[0]?.language ?? null,
  };
}

/** Posting lately, matching the keywords, in an allowed language or one the detector cannot tell. */
export function isWorthWatching(report: ChannelReport, allowedLanguages: string[]): boolean {
  const allowed = new Set(allowedLanguages.map((l) => l.toLowerCase()));
  const isReadable = allowed.size === 0 || !report.language || allowed.has(report.language);
  return report.lastPostDays <= MAX_QUIET_DAYS && report.matchingPerWeek > 0 && isReadable;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function searchLyzem(query: string, mode: LyzemMode): Promise<string[]> {
  const url = new URL(LYZEM_SEARCH);
  url.search = new URLSearchParams({
    q: query,
    f: mode,
    'per-page': String(RESULTS_PER_QUERY),
  }).toString();
  // A failed query costs its candidates only; the other queries and the watched channels still count.
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
  return res?.ok ? parseLyzemChannels(await res.text()) : [];
}

async function searchAll(queries: string[], onProgress: DiscoveryInput['onProgress']) {
  const requests = queries.flatMap((query) => LYZEM_MODES.map((mode) => ({ query, mode })));
  const found: string[] = [];
  for (const [i, { query, mode }] of requests.entries()) {
    onProgress({ step: 'search', done: i, total: requests.length });
    if (i > 0) await pause(LYZEM_PAUSE_MS);
    found.push(...(await searchLyzem(query, mode)));
  }
  return found;
}

type Read = { channel: string; page: ChannelPage };

/** The previews that answered; a group, a private channel or a person has none. */
async function readPreviews(channels: string[], onProgress: DiscoveryInput['onProgress']) {
  const queue = [...channels];
  const reads: Read[] = [];
  let done = 0;
  const worker = async () => {
    for (let channel = queue.shift(); channel; channel = queue.shift()) {
      const page = await fetchChannelPage(channel).catch(() => null);
      if (page) reads.push({ channel, page });
      onProgress({ step: 'read', done: ++done, total: channels.length });
    }
  };
  onProgress({ step: 'read', done, total: channels.length });
  await Promise.all(Array.from({ length: PREVIEW_CONCURRENCY }, worker));
  return reads;
}

const keyOf = (channel: string) => channel.toLowerCase();

/** Scores every channel the job sites name, and the ones the search finds worth watching, best first. */
export async function discoverChannels(input: DiscoveryInput): Promise<ChannelReport[]> {
  const { rules, onProgress } = input;
  const watched = new Set(input.watched.map(keyOf));
  const queries = searchQueries(input.titles, rules.allowedLanguages);
  const seen = new Set<string>();
  const reports: ChannelReport[] = [];
  let next = [...input.watched, ...(await searchAll(queries, onProgress))];
  for (let hop = 0; hop <= MAX_HOPS && next.length > 0; hop++) {
    const fresh = [...new Map(next.map((c) => [keyOf(c), c])).values()].filter(
      (c) => !seen.has(keyOf(c)),
    );
    for (const c of fresh) seen.add(keyOf(c));
    const kept = (await readPreviews(fresh, onProgress)).flatMap(({ channel, page }) => {
      const report = scoreChannel(channel, page, rules, Date.now());
      if (!report) return [];
      const isKept = isWorthWatching(report, rules.allowedLanguages);
      if (isKept || watched.has(keyOf(channel))) reports.push(report);
      return isKept ? [{ channel, page }] : [];
    });
    next = kept.flatMap(({ channel, page }) => linkedChannels(channel, page));
  }
  return reports.sort((a, b) => b.matchingPerWeek - a.matchingPerWeek);
}
