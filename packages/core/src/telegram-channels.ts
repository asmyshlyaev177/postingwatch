import { COMMENT_MARKER, isWebAddress } from './job-site-lines.js';

const HOSTS = new Set(['t.me', 'telegram.me']);
// A public username: a letter, then letters, digits and underscores, 5-32 in all.
export const CHANNEL_NAME = /^[a-z]\w{4,31}$/i;
// t.me paths that read like a username but are invites, shares and settings links.
const RESERVED = new Set([
  'joinchat',
  'addstickers',
  'addemoji',
  'addtheme',
  'share',
  'proxy',
  'socks',
  'setlanguage',
  'boost',
  'contact',
]);

/** The channel a t.me link names: `/s/<name>`, `/<name>` or `/<name>/<message id>`. */
export function channelOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (!HOSTS.has(u.hostname.replace(/^www\./, ''))) return null;
  const segments = u.pathname.split('/').filter(Boolean);
  const name = segments[0] === 's' ? segments[1] : segments[0];
  return name && CHANNEL_NAME.test(name) && !RESERVED.has(name.toLowerCase()) ? name : null;
}

/** The job-sites line that watches a channel: its web preview, which the telegram handler reads. */
export const channelLine = (channel: string): string => `https://t.me/s/${channel}`;

export interface ListedChannel {
  channel: string;
  /** False when every line naming it is commented out. */
  isOn: boolean;
}

const COMMENTED = new RegExp(`^(\\s*)${COMMENT_MARKER}\\s*`);

/** The line with its comment marker taken off, and whether it had one. */
function readLine(line: string): { text: string; isCommented: boolean } {
  const isCommented = COMMENTED.test(line);
  return { text: line.replace(COMMENTED, '$1').trim(), isCommented };
}

// A note in a comment is prose; only a line that is an address names a channel.
const channelOfLine = (line: string): string | null => {
  const { text } = readLine(line);
  return isWebAddress(text) ? channelOf(text) : null;
};

const isSame = (a: string | null, b: string): boolean => a?.toLowerCase() === b.toLowerCase();

/** Every channel the job sites name, commented out or not, once each in the order they appear. */
export function listedChannels(jobSites: string): ListedChannel[] {
  const byKey = new Map<string, ListedChannel>();
  for (const line of jobSites.split('\n')) {
    const channel = channelOfLine(line);
    if (!channel) continue;
    const isOn = !readLine(line).isCommented;
    const known = byKey.get(channel.toLowerCase());
    if (known) known.isOn ||= isOn;
    else byKey.set(channel.toLowerCase(), { channel, isOn });
  }
  return [...byKey.values()];
}

/** The job sites with a channel switched on or off, as Ctrl+/ in the field would: off comments
 *  its lines out, on takes a comment off or adds the line after the other channels. */
export function setChannelOn(jobSites: string, channel: string, isOn: boolean): string {
  const lines = jobSites.split('\n');
  const named = lines.flatMap((line, i) => (isSame(channelOfLine(line), channel) ? [i] : []));
  const live = named.filter((i) => !readLine(lines[i]).isCommented);
  if (!isOn) {
    for (const i of live) lines[i] = `${COMMENT_MARKER} ${lines[i]}`;
    return lines.join('\n');
  }
  if (live.length > 0) return jobSites;
  if (named.length > 0) {
    lines[named[0]] = lines[named[0]].replace(COMMENTED, '$1');
    return lines.join('\n');
  }
  return withLineAdded(lines, channelLine(channel));
}

function withLineAdded(lines: string[], line: string): string {
  const lastChannel = lines.findLastIndex((l) => channelOfLine(l) !== null);
  if (lastChannel >= 0) return lines.toSpliced(lastChannel + 1, 0, line).join('\n');
  const body = lines.join('\n');
  if (body.trim() === '') return line;
  return body.endsWith('\n') ? `${body}${line}\n` : `${body}\n${line}`;
}

export interface ChannelRow<R> extends ListedChannel {
  /** Null for a channel the job sites name and no discovery has read. */
  report: R | null;
}

/** The discovered channels in their order, then the listed ones no run has read: a switch never
 *  moves its row, since the order does not depend on it. */
export function joinChannels<R extends { channel: string }>(
  jobSites: string,
  reports: R[],
): ChannelRow<R>[] {
  const keyOf = (channel: string) => channel.toLowerCase();
  const listed = listedChannels(jobSites);
  const isOn = new Map(listed.map((l) => [keyOf(l.channel), l.isOn]));
  const reported = new Set(reports.map((r) => keyOf(r.channel)));
  return [
    ...reports.map((report) => ({
      channel: report.channel,
      isOn: isOn.get(keyOf(report.channel)) ?? false,
      report,
    })),
    ...listed.filter((l) => !reported.has(keyOf(l.channel))).map((l) => ({ ...l, report: null })),
  ];
}
