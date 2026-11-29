import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { readSetting, readSettingsFromEnv, SETTINGS, toEnvValue } from '#src/settings-registry.js';
import { matchesBlacklistedUrl } from '#src/url.js';

describe('readSetting', () => {
  it('reads a flag by its word, and anything else as the default', () => {
    const spec = SETTINGS.humanInput;
    expect(readSetting(spec, 'true')).toBe(true);
    expect(readSetting(spec, '1')).toBe(true);
    expect(readSetting(spec, 'FALSE')).toBe(false);
    expect(readSetting(spec, '0')).toBe(false);
    expect(readSetting(spec, '')).toBe(false);
    expect(readSetting(spec, 'sometimes')).toBe(false);
    expect(readSetting(SETTINGS.botFocusTab, 'sometimes')).toBe(true);
  });

  it('reads a number, keeping the floor the spec names', () => {
    expect(readSetting(SETTINGS.classifyWorkers, '0')).toBe(1);
    expect(readSetting(SETTINGS.classifyWorkers, 'many')).toBe(5);
    expect(readSetting(SETTINGS.classifyWorkers, '')).toBe(5);
    expect(readSetting(SETTINGS.seenTtlDays, '-3')).toBe(0);
  });

  it('splits a list on commas and drops blanks', () => {
    expect(readSetting(SETTINGS.keywords, ' react , ,next.js')).toEqual(['react', 'next.js']);
    expect(readSetting(SETTINGS.keywords, '')).toEqual([]);
  });

  it('keeps a blank prose value blank and a blank address at its default', () => {
    expect(readSetting(SETTINGS.mergedPrompt, '')).toBe('');
    expect(readSetting(SETTINGS.openrouterUrl, '')).toBe('https://openrouter.ai/api');
    expect(readSetting(SETTINGS.openrouterUrl, 'http://x.test')).toBe('http://x.test');
  });

  it('lowercases places and keeps only known work types', () => {
    expect(readSetting(SETTINGS.excludedLocations, 'Russia, Belarus')).toEqual([
      'russia',
      'belarus',
    ]);
    expect(readSetting(SETTINGS.workTypes, 'Remote,office,hybrid')).toEqual(['remote', 'hybrid']);
  });
});

describe('readSettingsFromEnv', () => {
  it('follows the credentials when a notifier toggle is unset', () => {
    const on = readSettingsFromEnv({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: 'c' });
    expect(on.telegramEnabled).toBe(true);
    expect(readSettingsFromEnv({ TELEGRAM_BOT_TOKEN: 't' }).telegramEnabled).toBe(false);
    expect(readSettingsFromEnv({ NOTIFY_TO: 'me@x.test', EMAIL_ENABLED: '' }).emailEnabled).toBe(
      true,
    );
    expect(
      readSettingsFromEnv({ NOTIFY_TO: 'me@x.test', EMAIL_ENABLED: 'false' }).emailEnabled,
    ).toBe(false);
  });

  it('reads the companies the Google sweep excludes as a list', () => {
    expect(
      readSettingsFromEnv({ GOOGLE_EXCLUDED_COMPANIES: 'Jobgether, Acme Corp' })
        .googleExcludedCompanies,
    ).toEqual(['Jobgether', 'Acme Corp']);
  });

  // Jobgether is a junk board, excluded for everyone.
  it('excludes Jobgether from the Google sweep and blacklists it by default', () => {
    expect(SETTINGS.googleExcludedCompanies.default).toEqual(['Jobgether']);
    expect(SETTINGS.blacklistedCompanies.default).toContain('Jobgether');
  });

  // The exclusion note promises these names flood results with postings the blacklist drops anyway.
  it('blacklists every company the Google sweep excludes by default', () => {
    const blacklisted = SETTINGS.blacklistedCompanies.default.map((name) => name.toLowerCase());
    for (const name of SETTINGS.googleExcludedCompanies.default) {
      expect(blacklisted).toContain(name.toLowerCase());
    }
  });

  it('reads a key the shell set over the default, as written', () => {
    const values = readSettingsFromEnv({ DATA_DIR: 'scratch/data', SMTP_SECURE: '1' });
    expect(values.dataDir).toBe('scratch/data');
    expect(values.smtpSecure).toBe(true);
  });
});

describe('BLACKLISTED_URLS', () => {
  const spec = SETTINGS.blacklistedUrls;

  it('lowercases hosts and paths, keeping a re: entry as written', () => {
    expect(readSetting(spec, 'Example.com/Careers, jobs.example.org')).toEqual([
      'example.com/careers',
      'jobs.example.org',
    ]);
    expect(readSetting(spec, String.raw`X.com` + '\n' + String.raw`re:/\D{2,4}/`)).toEqual([
      'x.com',
      String.raw`re:/\D{2,4}/`,
    ]);
  });

  it('skips t.me contact, invite and channel links but keeps a message, which a channel lists as a posting', () => {
    const blocks = (url: string) => matchesBlacklistedUrl(url, spec.default) !== null;
    expect(blocks('https://t.me/acme_hr')).toBe(true);
    expect(blocks('https://t.me/s/acme_jobs')).toBe(true);
    expect(blocks('https://t.me/joinchat/AbCd123')).toBe(true);
    expect(blocks('https://t.me/Acme_Jobs/102')).toBe(false);
  });

  // A shell value is one line: a pattern runs to its end, so it goes last.
  it('reads a re: entry in a shell comma list to the end of the line', () => {
    expect(readSetting(spec, String.raw`X.com, re:/\D{2,4}/`)).toEqual([
      'x.com',
      String.raw`re:/\D{2,4}/`,
    ]);
  });

  it('reads back what it was written as, commas inside a pattern included', () => {
    const list = ['x.com', String.raw`re:/\d{2,4}/`, '*/blog/*'];
    expect(readSetting(spec, toEnvValue(list, spec.env))).toEqual(list);
    expect(readSetting(spec, toEnvValue([String.raw`re:/\d{2,4}/`], spec.env))).toEqual([
      String.raw`re:/\d{2,4}/`,
    ]);
  });
});

describe('a list whose entries may hold a comma', () => {
  const companies = SETTINGS.blacklistedCompanies;
  const places = SETTINGS.excludedLocations;
  const roundTrip = <K extends 'blacklistedCompanies' | 'excludedLocations'>(
    key: K,
    list: string[],
  ) => readSetting(SETTINGS[key], toEnvValue(list, SETTINGS[key].env));

  it('reads back every entry it was written as, commas included', () => {
    for (const list of [['Alation, Inc.'], ['Acme', 'Smith, Jones & Co'], []]) {
      expect(roundTrip('blacklistedCompanies', list)).toEqual(list);
    }
    expect(roundTrip('excludedLocations', ['Moldova, Republic of'])).toEqual([
      'moldova, republic of',
    ]);
  });

  // What the settings schema lets through: trimmed entries, none blank, none holding a line break.
  const entry = fc
    .string({ minLength: 1, maxLength: 12 })
    .map((s) => s.replace(/[\r\n]/g, ' ').trim())
    .filter(Boolean);

  it('round-trips any list the form can save', () => {
    fc.assert(
      fc.property(fc.array(entry, { maxLength: 6 }), (list) => {
        expect(roundTrip('blacklistedCompanies', list)).toEqual(list);
        expect(roundTrip('excludedLocations', list)).toEqual(list.map((e) => e.toLowerCase()));
      }),
    );
  });

  it('still reads a shell value as a comma list', () => {
    expect(readSetting(companies, 'Acme, Globex')).toEqual(['Acme', 'Globex']);
    expect(readSetting(places, 'Russia, Belarus')).toEqual(['russia', 'belarus']);
  });
});
