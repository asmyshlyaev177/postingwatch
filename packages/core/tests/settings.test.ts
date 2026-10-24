import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { parse as parseJsonc } from 'jsonc-parser';

// Set before config.ts is imported, so the module reads throwaway files and no
// test can touch the real ones. Hoisted code runs before the imports above are
// initialized, so the paths are built from `process` alone.
const files = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-settings-${process.pid}`;
  process.env.SETTINGS_FILE = `${dir}/settings.jsonc`;
  delete process.env.JOB_SITES;
  // Set in the shell, as a scratch run would: a reload of the file must leave it be.
  process.env.GOOGLE_SEARCH_KEYWORDS = 'Frontend';
  return { dir, settings: `${dir}/settings.jsonc` };
});

vi.mock('#src/debug.js', () => ({ log: vi.fn(), logEvent: vi.fn() }));

const { config, rebuildConfig } = await import('#src/config.js');
const { DEFAULT_JOB_SITES } = await import('#src/default-job-sites.js');
const { DEFAULT_AREAS } = await import('#src/area-lines.js');
const { DEFAULT_PRESCREEN_PROMPT } = await import('#src/prescreen-prompt.js');
const { getSiteLines } = await import('#src/job-site-lines.js');
const { getLlmConn } = await import('#src/llm.js');
const { log } = await import('#src/debug.js');
const { ensureSettingsFile, readSettings, reloadSettings, writeSettings } =
  await import('#src/settings.js');
const { SETTINGS } = await import('#src/settings-registry.js');
const { settingsUpdate } = await import('#src/settings-schema.js');

const siteUrls = (jobSites: string): string[] => getSiteLines(jobSites).map((l) => l.text);

const read = (): Record<string, unknown> =>
  parseJsonc(fs.readFileSync(files.settings, 'utf8')) as Record<string, unknown>;

beforeEach(() => {
  fs.mkdirSync(path.dirname(files.settings), { recursive: true });
  fs.rmSync(files.settings, { force: true });
});

describe('writeSettings', () => {
  it('persists to the file and applies to the running config', () => {
    const view = writeSettings({ maxAgeDays: 21, keywords: ['go', ' rust '], humanInput: true });

    expect(config.maxAgeDays).toBe(21);
    expect(config.keywords).toEqual(['go', 'rust']);
    expect(config.humanInput).toBe(true);
    expect(view.maxAgeDays).toBe(21);

    const saved = read();
    expect(saved.MAX_AGE_DAYS).toBe(21);
    expect(saved.KEYWORDS).toEqual(['go', 'rust']);
    expect(saved.HUMAN_INPUT).toBe(true);
  });

  it('writes a key the file predates in its place, with its note', () => {
    writeSettings({ maxAgeDays: 4 });
    const seeded = fs.readFileSync(files.settings, 'utf8');
    // A file from before the key existed: the key and its note taken out by hand.
    const older = seeded.replace(/\n {2}\/\/ [^\n]*\n {2}"GOOGLE_SEARCH_MATCH": "any",/, '');
    expect(older).not.toContain('"GOOGLE_SEARCH_MATCH":');
    fs.writeFileSync(files.settings, older);

    writeSettings({ googleSearchMatch: 'all' });
    const text = fs.readFileSync(files.settings, 'utf8');
    expect(read().GOOGLE_SEARCH_MATCH).toBe('all');
    const keys = Object.keys(read());
    expect(keys.indexOf('GOOGLE_SEARCH_MATCH')).toBe(keys.indexOf('GOOGLE_SEARCH_KEYWORDS') + 1);
    expect(text).toContain(
      `\n  // ${SETTINGS.googleSearchMatch.note}\n  "GOOGLE_SEARCH_MATCH": "all",`,
    );
  });

  it('seeds every key with a comment on the first save', () => {
    writeSettings({ maxAgeDays: 4 });
    const text = fs.readFileSync(files.settings, 'utf8');

    expect(text).toContain('// Ignore postings older than');
    expect(Object.keys(read())).toContain('MERGED_PROMPT');
    expect(read().WORK_TYPES).toEqual(config.workTypes);
  });

  it('keeps the comments and any hand-added key when it edits one value', () => {
    writeSettings({ maxAgeDays: 4 });
    const withExtra = fs
      .readFileSync(files.settings, 'utf8')
      .replace('{\n', '{\n  // mine\n  "CRON_SCHEDULE": "0 9 * * *",\n');
    fs.writeFileSync(files.settings, withExtra);

    writeSettings({ maxAgeDays: 30 });
    const text = fs.readFileSync(files.settings, 'utf8');

    expect(read().MAX_AGE_DAYS).toBe(30);
    expect(read().CRON_SCHEDULE).toBe('0 9 * * *');
    expect(text).toContain('// mine');
    expect(text).toContain('// Ignore postings older than');
  });

  it('stores a prompt holding backticks and newlines, which .env could not quote', () => {
    const prompt = 'Answer in ```json\nfences``` and keep "quotes" plus a # hash.';
    writeSettings({ mergedPrompt: prompt });

    expect(read().MERGED_PROMPT).toEqual(prompt.split('\n'));
    expect(config.mergedPrompt).toBe(prompt);
  });

  // The model-down dialog sends the reader here to swap the model, then to Run.
  it('switches the AI model without a restart', () => {
    const view = writeSettings({
      openrouterApiKey: 'sk-or-test',
      openrouterPaidModel: 'deepseek/deepseek-v4-flash',
    });

    expect(view.openrouterPaidModel).toBe('deepseek/deepseek-v4-flash');
    expect(read().OPENROUTER_PAID_MODEL).toBe('deepseek/deepseek-v4-flash');
    expect(getLlmConn().model).toBe('deepseek/deepseek-v4-flash');
  });

  it('keeps a secret the update leaves out, and stores one it sends', () => {
    writeSettings({ openrouterApiKey: 'sk-first' });
    expect(config.openrouter.apiKey).toBe('sk-first');

    writeSettings({ maxAgeDays: 5 });
    expect(config.openrouter.apiKey).toBe('sk-first');
    expect(read().OPENROUTER_API_KEY).toBe('sk-first');

    writeSettings({ openrouterApiKey: 'sk-second' });
    expect(config.openrouter.apiKey).toBe('sk-second');
  });

  it('never returns a secret, only whether one is stored', () => {
    const view = writeSettings({ openrouterApiKey: 'sk-secret', telegramBotToken: '' });
    expect(view.openrouterApiKey).toBe('');
    expect(view.secretsSet.openrouterApiKey).toBe(true);
    expect(view.secretsSet.telegramBotToken).toBe(false);
    expect(JSON.stringify(view)).not.toContain('sk-secret');
  });

  it('switches a channel off without discarding its credentials', () => {
    writeSettings({ telegramEnabled: true, telegramBotToken: '123:abc', telegramChatId: '7' });
    expect(config.telegram.enabled).toBe(true);

    writeSettings({ telegramEnabled: false });
    expect(config.telegram.enabled).toBe(false);
    expect(config.telegram.botToken).toBe('123:abc');
    expect(readSettings().secretsSet.telegramBotToken).toBe(true);
  });

  it('stores the ghost switch and applies it live, off by default', () => {
    expect(readSettings().ghostAsDropped).toBe(false);
    const view = writeSettings({ ghostAsDropped: true });

    expect(config.ghostAsDropped).toBe(true);
    expect(view.ghostAsDropped).toBe(true);
    expect(read().GHOST_AS_DROPPED).toBe(true);

    writeSettings({ ghostAsDropped: false });
    expect(config.ghostAsDropped).toBe(false);
  });

  it('stores the job sites a line each, comments included, and applies them live', () => {
    const jobSites =
      '// ATS boards\nhttps://a.example/boards\n\n// https://off.example/\nhttps://b.example/';
    const view = writeSettings({ jobSites });

    expect(read().JOB_SITES).toEqual(jobSites.split('\n'));
    expect(config.jobSites).toBe(jobSites);
    expect(view.jobSites).toBe(jobSites);
    expect(siteUrls(config.jobSites)).toEqual(['https://a.example/boards', 'https://b.example/']);
  });

  it('stores the areas a line each, the relevant ones as a list, and applies both live', () => {
    const areas =
      '// what the model sorts a posting into\nsales: closes deals\nsupport: answers tickets';
    writeSettings({ areas, relevantAreas: ['sales'], minRelevantShare: 70 });
    expect(read().AREAS).toEqual(areas.split('\n'));
    expect(read().RELEVANT_AREAS).toEqual(['sales']);
    expect(config.areas).toBe(areas);
    expect(config.relevantAreas).toEqual(['sales']);
    expect(config.minRelevantShare).toBe(70);
  });

  it('names an area line that is not `label: definition`, leaving the file alone', () => {
    writeSettings({ maxAgeDays: 9 });
    const before = fs.readFileSync(files.settings, 'utf8');
    expect(() => writeSettings({ areas: 'sales: closes deals\nsupport' })).toThrow(
      /line 2 needs `label: what belongs to it`: support/,
    );
    expect(fs.readFileSync(files.settings, 'utf8')).toBe(before);
  });

  it('names a job-sites line that is not a web address, leaving the file alone', () => {
    writeSettings({ maxAgeDays: 7 });
    const before = fs.readFileSync(files.settings, 'utf8');

    expect(() => writeSettings({ jobSites: 'https://a.example/\n// fine\nhtps://b' })).toThrow(
      /line 3 is not a web address: htps:\/\/b/,
    );
    expect(() => writeSettings({ jobSites: 'javascript:alert(1)' })).toThrow(/line 1/);
    expect(fs.readFileSync(files.settings, 'utf8')).toBe(before);
  });

  it('seeds the pre-screen questions as lines and reads a blank back as the shipped wording', () => {
    writeSettings({ maxAgeDays: 8 });
    expect(read().PRESCREEN_PROMPT).toEqual(DEFAULT_PRESCREEN_PROMPT.split('\n'));
    expect(config.prescreenPrompt).toBe(DEFAULT_PRESCREEN_PROMPT);

    const edited = DEFAULT_PRESCREEN_PROMPT.replace(
      'YES: a single job posting',
      'YES: one posting',
    );
    writeSettings({ prescreenPrompt: edited });
    expect(read().PRESCREEN_PROMPT).toEqual(edited.split('\n'));
    expect(config.prescreenPrompt).toBe(edited);

    writeSettings({ prescreenPrompt: '' });
    expect(config.prescreenPrompt).toBe(DEFAULT_PRESCREEN_PROMPT);
    expect(readSettings().prescreenPrompt).toBe(DEFAULT_PRESCREEN_PROMPT);
  });

  it('names the pre-screen question a broken text gets wrong, leaving the file alone', () => {
    writeSettings({ maxAgeDays: 7 });
    const before = fs.readFileSync(files.settings, 'utf8');
    const noSalary = DEFAULT_PRESCREEN_PROMPT.slice(
      0,
      DEFAULT_PRESCREEN_PROMPT.indexOf('# belowMinSalary'),
    );
    expect(() => writeSettings({ prescreenPrompt: noSalary })).toThrow(/belowMinSalary.*missing/);
    expect(() => writeSettings({ prescreenPrompt: '# isWhat\nAsk.\nYES: y\nNO: n' })).toThrow(
      /isWhat/,
    );
    expect(fs.readFileSync(files.settings, 'utf8')).toBe(before);
  });

  it('rejects a value the schema does not allow, leaving the file alone', () => {
    writeSettings({ maxAgeDays: 7 });
    const before = fs.readFileSync(files.settings, 'utf8');

    expect(() => writeSettings({ maxAgeDays: -1 })).toThrow();
    expect(() => writeSettings({ smtpPort: 99_999 })).toThrow();
    expect(fs.readFileSync(files.settings, 'utf8')).toBe(before);
    expect(config.maxAgeDays).toBe(7);
  });

  it('leaves the file alone and logs nothing for an update that changes nothing', () => {
    writeSettings({ maxAgeDays: 7 });
    const before = fs.statSync(files.settings).ino;
    vi.mocked(log).mockClear();

    const view = writeSettings({});

    expect(view.maxAgeDays).toBe(7);
    // saveFile renames a temp file over the old one, so a rewrite shows as a new inode.
    expect(fs.statSync(files.settings).ino).toBe(before);
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('[settings] updated'));
  });
});

describe('what the job sites and the prompt may hold', () => {
  it('refuses a URL line holding anything past the address, a note included', () => {
    for (const siteLine of [
      'https://a.example/jobs // flaky',
      'https://a.example/jobs https://b.example/jobs',
      'https://a.example/jobs, https://b.example/jobs',
    ]) {
      expect(() => writeSettings({ jobSites: siteLine })).toThrow(/line 1 is not a web address/);
    }
  });

  // Google has no escape inside a quoted phrase, so a quote in a term ends the phrase early.
  it.each(['googleSearchKeywords', 'googleExcludedCompanies'] as const)(
    'refuses a double quote in an item of %s, naming the item',
    (key) => {
      const parsed = settingsUpdate.safeParse({ [key]: ['Frontend', 'Acme "Labs"'] });

      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([[key, 1]]);
      expect(settingsUpdate.safeParse({ [key]: ['Frontend', "Acme's Labs"] }).success).toBe(true);
    },
  );

  // A fetch run is handed both as environment variables, which Windows caps at 32,767 characters.
  it('caps the job sites and the merged prompt at what an environment variable holds', () => {
    const sites = 'https://a.example/jobs\n'.repeat(1_400);
    expect(sites.length).toBeGreaterThan(32_000);

    expect(() => writeSettings({ jobSites: sites })).toThrow(/at most 32000 characters/);
    expect(() => writeSettings({ mergedPrompt: 'x'.repeat(32_001) })).toThrow(/at most 32000/);
    expect(() => writeSettings({ mergedPrompt: 'x'.repeat(32_000) })).not.toThrow();
  });

  it('names five bad lines at most, however many a paste holds', () => {
    const pasted = Array.from({ length: 20_000 }, (_, i) => `not a site ${i}`).join('\n');

    let message = '';
    try {
      writeSettings({ jobSites: pasted });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('line 1 is not a web address: not a site 0');
    expect(message).toContain('line 5 is not a web address');
    expect(message).not.toContain('line 6 ');
    expect(message).toContain('and 19995 more lines like them');
    expect(message.length).toBeLessThan(2_000);
  });

  it('quotes a long bad line only in part', () => {
    expect(() => writeSettings({ jobSites: `x${'y'.repeat(10_000)}` })).toThrow(
      new RegExp(`: x${'y'.repeat(119)}…`),
    );
  });
});

describe('a company or place holding a comma', () => {
  it('stays one entry, saved from the form or read from the file', () => {
    writeSettings({
      blacklistedCompanies: ['Alation, Inc.'],
      excludedLocations: ['Moldova, Republic of'],
    });
    expect(read().BLACKLISTED_COMPANIES).toEqual(['Alation, Inc.']);
    expect(config.blacklistedCompanies).toEqual(['Alation, Inc.']);
    expect(config.excludedLocations).toEqual(['moldova, republic of']);

    fs.writeFileSync(
      files.settings,
      JSON.stringify({
        BLACKLISTED_COMPANIES: ['Smith, Jones & Co'],
        EXCLUDED_LOCATIONS: ['Korea, Republic of', 'Iran'],
      }),
    );
    reloadSettings();
    expect(config.blacklistedCompanies).toEqual(['Smith, Jones & Co']);
    expect(config.excludedLocations).toEqual(['korea, republic of', 'iran']);
  });
});

describe('a re: entry in BLACKLISTED_URLS', () => {
  const ranged = String.raw`re:/\d{2,4}/[A-Z]`;

  it('reaches the config whole, saved from the form or read from the file', () => {
    writeSettings({ blacklistedUrls: ['x.com', ranged] });
    expect(read().BLACKLISTED_URLS).toEqual(['x.com', ranged]);
    expect(config.blacklistedUrls).toEqual(['x.com', ranged]);

    fs.writeFileSync(files.settings, JSON.stringify({ BLACKLISTED_URLS: [ranged, 'Y.com'] }));
    reloadSettings();
    expect(config.blacklistedUrls).toEqual([ranged, 'y.com']);
  });

  // Each would throw on every link, or drop every link.
  it('is refused when its pattern does not compile, is empty or matches any text', () => {
    expect(() => writeSettings({ blacklistedUrls: ['re:('] })).toThrow(/re:\(/);
    expect(() => writeSettings({ blacklistedUrls: ['re: '] })).toThrow(/no pattern/);
    for (const entry of ['re:a*', 're:/', 're:.', 're:/(blog|news)*']) {
      expect(() => writeSettings({ blacklistedUrls: ['x.com', entry] }), entry).toThrow(
        /blocks job links/,
      );
    }
    // Saved as one entry, it would read back as two.
    expect(() => writeSettings({ blacklistedUrls: ['re:/a/\nb.com'] })).toThrow(/line break/);
  });
});

describe.skipIf(process.platform === 'win32')('the settings file on disk', () => {
  const mode = () => fs.statSync(files.settings).mode & 0o777;

  it('is readable by its owner only, seeded or saved', () => {
    ensureSettingsFile();
    expect(mode()).toBe(0o600);

    fs.chmodSync(files.settings, 0o644);
    writeSettings({ maxAgeDays: 6 });
    expect(mode()).toBe(0o600);
  });

  it('is written 0600 even over a temp file a crash left behind', () => {
    fs.writeFileSync(`${files.settings}.tmp`, 'left over', { mode: 0o644 });
    writeSettings({ maxAgeDays: 6 });
    expect(mode()).toBe(0o600);
  });
});

describe('reloadSettings', () => {
  const handEdit = (values: Record<string, unknown>) =>
    fs.writeFileSync(files.settings, `// edited by hand\n${JSON.stringify(values, null, 2)}\n`);

  beforeEach(() => {
    delete process.env.JOB_SITES;
    delete process.env.MAX_AGE_DAYS;
    rebuildConfig();
  });

  it('takes a hand edit to the file without a restart', () => {
    handEdit({ JOB_SITES: ['// by hand', 'https://hand.example/jobs'], MAX_AGE_DAYS: 21 });
    reloadSettings();

    expect(config.maxAgeDays).toBe(21);
    expect(siteUrls(config.jobSites)).toEqual(['https://hand.example/jobs']);
    expect(readSettings().jobSites).toBe('// by hand\nhttps://hand.example/jobs');
  });

  it('lets a key the file no longer holds fall back to its default', () => {
    handEdit({ MAX_AGE_DAYS: 21, JOB_SITES: ['https://hand.example/jobs'] });
    reloadSettings();
    handEdit({});
    reloadSettings();

    expect(config.maxAgeDays).toBe(3);
    expect(config.jobSites).toBe(DEFAULT_JOB_SITES);
  });

  // FETCH_SCHEDULE held a cron in a build that never shipped; a file one of its APIs seeded still has it.
  it('ignores a key no setting reads, and still saves around it', () => {
    handEdit({ FETCH_SCHEDULE: '0 * * * *', FETCH_EVERY_MINUTES: 90, MAX_AGE_DAYS: 21 });
    reloadSettings();

    expect(config.fetchSchedule).toEqual({ everyMinutes: 90, enabled: false });
    expect(readSettings()).not.toHaveProperty('fetchSchedule');
    writeSettings({ fetchScheduleEnabled: true });
    expect(read()).toMatchObject({ FETCH_EVERY_MINUTES: 90, FETCH_SCHEDULE_ENABLED: true });
    expect(config.fetchSchedule).toEqual({ everyMinutes: 90, enabled: true });
  });

  it('leaves a key set in the shell as it is', () => {
    const before = config.googleSearchKeywords;
    handEdit({ GOOGLE_SEARCH_KEYWORDS: ['Backend'] });
    reloadSettings();

    expect(config.googleSearchKeywords).toEqual(before);
    expect(config.googleSearchKeywords).not.toContain('Backend');
  });

  it('keeps the settings in use while the file does not parse', () => {
    handEdit({ MAX_AGE_DAYS: 21 });
    reloadSettings();
    fs.writeFileSync(files.settings, '{ "MAX_AGE_DAYS": 30, oops }');
    reloadSettings();

    expect(config.maxAgeDays).toBe(21);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('does not parse'), 'warn');
  });

  it('hands a hand-edited model to the next model call', () => {
    handEdit({ OPENROUTER_API_KEY: 'sk-or-test', OPENROUTER_PAID_MODEL: 'vendor/model-b' });
    reloadSettings();

    expect(getLlmConn().model).toBe('vendor/model-b');
  });
});

describe('ensureSettingsFile', () => {
  // A save above put its JOB_SITES and AREAS into the process, as a save does.
  beforeEach(() => {
    delete process.env.JOB_SITES;
    delete process.env.AREAS;
    rebuildConfig();
  });

  it('seeds a missing file with every key, the default job sites a line each', () => {
    expect(ensureSettingsFile()).toBe(true);

    const text = fs.readFileSync(files.settings, 'utf8');
    expect(read().JOB_SITES).toEqual(DEFAULT_JOB_SITES.split('\n'));
    expect(text).toContain('// Listing pages the fetcher walks, one per line.');
    expect(text).toContain('// Ignore postings older than');
  });

  it('leaves a file that is already there as it is', () => {
    writeSettings({ maxAgeDays: 9 });
    const before = fs.readFileSync(files.settings, 'utf8');

    expect(ensureSettingsFile()).toBe(false);
    expect(fs.readFileSync(files.settings, 'utf8')).toBe(before);
  });

  // A fresh install saves them back unchanged on its first save; a line the check
  // refused would turn that save into a 400.
  it('seeds default areas that a save accepts as they are', () => {
    ensureSettingsFile();
    expect(read().AREAS).toEqual(DEFAULT_AREAS.split('\n'));
    expect(() => writeSettings({ areas: readSettings().areas })).not.toThrow();
  });

  it('seeds default job sites that a save accepts as they are', () => {
    expect(() => writeSettings({ jobSites: DEFAULT_JOB_SITES })).not.toThrow();
    expect(siteUrls(DEFAULT_JOB_SITES).length).toBeGreaterThan(0);
  });
});

describe('a multi-line prompt', () => {
  const PROMPT = [
    'You are a job-posting analyst.',
    '',
    'Output exactly this shape:',
    '{"isJob": true|false}',
    'Return ONLY the JSON object.',
  ].join('\n');

  it('keeps its newlines in the file instead of one escaped run', () => {
    writeSettings({ mergedPrompt: PROMPT });
    const text = fs.readFileSync(files.settings, 'utf8');

    expect(read().MERGED_PROMPT).toEqual(PROMPT.split('\n'));
    expect(text).toContain('"Return ONLY the JSON object."');
    expect(text).not.toContain('\\n');
  });

  it('reads back as the same string the form sent', () => {
    writeSettings({ mergedPrompt: PROMPT });
    expect(config.mergedPrompt).toBe(PROMPT);
    expect(readSettings().mergedPrompt).toBe(PROMPT);
  });

  it('survives a round trip that edits something else', () => {
    writeSettings({ mergedPrompt: PROMPT });
    writeSettings({ maxAgeDays: 6 });
    expect(config.mergedPrompt).toBe(PROMPT);
  });

  it('stays a plain string while it has only one line', () => {
    writeSettings({ mergedPrompt: 'one line only' });
    expect(read().MERGED_PROMPT).toBe('one line only');
    expect(config.mergedPrompt).toBe('one line only');
  });

  // The lists next to it are comma-joined; only prose splits on newlines.
  it('does not change how a list is stored', () => {
    writeSettings({ keywords: ['react', 'vue'] });
    expect(read().KEYWORDS).toEqual(['react', 'vue']);
    expect(config.keywords).toEqual(['react', 'vue']);
  });
});

describe('a path saved from the form', () => {
  it('is stored as written, never as the absolute default it resolves to', () => {
    delete process.env.DATA_DIR;
    rebuildConfig();
    expect(readSettings().dataDir).toBe('');
    writeSettings({ dataDir: '' });
    expect(read().DATA_DIR).toBe('');
    expect(config.dataDir).toMatch(/[\\/]data$/);

    writeSettings({ dataDir: 'scratch/data' });
    expect(read().DATA_DIR).toBe('scratch/data');
    expect(readSettings().dataDir).toBe('scratch/data');
    expect(config.dataDir).toMatch(/[\\/]scratch[\\/]data$/);
    delete process.env.DATA_DIR;
    rebuildConfig();
  });
});
