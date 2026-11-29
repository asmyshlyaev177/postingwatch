import { describe, it, expect } from 'vitest';
import { channelOf, joinChannels, listedChannels, setChannelOn } from '#src/telegram-channels.js';

const SITES = [
  'https://www.linkedin.com/jobs/search?keywords=React',
  '// Telegram channels, read through t.me/s',
  'https://t.me/s/Cobalt_Heron_Jobs',
  '// https://t.me/s/amber_badger_it',
  'https://weworkremotely.com/remote-jobs/search',
].join('\n');

describe('channelOf', () => {
  it('reads the channel from a preview, a channel or a message link, and nothing else', () => {
    expect(channelOf('https://t.me/s/cobalt_heron_jobs')).toBe('cobalt_heron_jobs');
    expect(channelOf('https://telegram.me/cobalt_heron_jobs/102')).toBe('cobalt_heron_jobs');
    expect(channelOf('https://t.me/joinchat/AbCdEf123')).toBeNull();
    expect(channelOf('https://t.me/abc')).toBeNull();
    expect(channelOf('https://example.com/s/cobalt_heron_jobs')).toBeNull();
    expect(channelOf('not a url')).toBeNull();
  });
});

describe('listedChannels', () => {
  it('lists each channel line once, on unless every line naming it is commented out', () => {
    const sites = `${SITES}\n// https://t.me/s/cobalt_heron_jobs\n// see t.me/s/basalt_anchor_it`;
    expect(listedChannels(sites)).toEqual([
      { channel: 'Cobalt_Heron_Jobs', isOn: true },
      { channel: 'amber_badger_it', isOn: false },
    ]);
  });
});

describe('setChannelOn', () => {
  it('comments out every live line naming the channel, whatever its case', () => {
    const off = setChannelOn(SITES, 'cobalt_heron_jobs', false);
    expect(off.split('\n')[2]).toBe('// https://t.me/s/Cobalt_Heron_Jobs');
    expect(listedChannels(off)).toContainEqual({ channel: 'Cobalt_Heron_Jobs', isOn: false });
  });

  it('takes the comment off a line it turned off, so a round trip leaves the text as it was', () => {
    expect(
      setChannelOn(setChannelOn(SITES, 'cobalt_heron_jobs', false), 'cobalt_heron_jobs', true),
    ).toBe(SITES);
    expect(setChannelOn(SITES, 'amber_badger_it', true).split('\n')[3]).toBe(
      'https://t.me/s/amber_badger_it',
    );
  });

  it('adds a channel the lines lack after the last channel line', () => {
    const on = setChannelOn(SITES, 'basalt_anchor_it', true).split('\n');
    expect(on[4]).toBe('https://t.me/s/basalt_anchor_it');
    expect(on).toHaveLength(6);
  });

  it('adds it at the end when no line names a channel, keeping a final newline', () => {
    expect(setChannelOn('https://a.example/jobs\n', 'basalt_anchor_it', true)).toBe(
      'https://a.example/jobs\nhttps://t.me/s/basalt_anchor_it\n',
    );
    expect(setChannelOn('', 'basalt_anchor_it', true)).toBe('https://t.me/s/basalt_anchor_it');
  });

  it('changes nothing when the channel is already as asked', () => {
    for (const [channel, isOn] of [
      ['cobalt_heron_jobs', true],
      ['amber_badger_it', false],
      ['basalt_anchor_it', false],
    ] as const) {
      expect(setChannelOn(SITES, channel, isOn)).toBe(SITES);
    }
  });
});

describe('joinChannels', () => {
  it('keeps the reports in their order, then the listed channels no run read', () => {
    const reports = [{ channel: 'basalt_anchor_it' }, { channel: 'cobalt_heron_jobs' }];
    expect(joinChannels(SITES, reports)).toEqual([
      { channel: 'basalt_anchor_it', isOn: false, report: reports[0] },
      { channel: 'cobalt_heron_jobs', isOn: true, report: reports[1] },
      { channel: 'amber_badger_it', isOn: false, report: null },
    ]);
  });
});
