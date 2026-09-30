import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Neither live config file is read: each test names the settings file it means.
const dir = vi.hoisted(() => {
  const scratch = `${process.env.TMPDIR ?? '/tmp'}/jobbot-sites-${process.pid}`;
  process.env.ENV_FILE = `${scratch}/none.env`;
  process.env.SETTINGS_FILE = `${scratch}/none.jsonc`;
  delete process.env.JOB_SITES;
  return scratch;
});

vi.mock('@jobbot/core/debug', () => ({ log: vi.fn() }));

const saved = { settings: process.env.SETTINGS_FILE, jobSites: process.env.JOB_SITES };

afterEach(() => {
  process.env.SETTINGS_FILE = saved.settings;
  if (saved.jobSites === undefined) delete process.env.JOB_SITES;
  else process.env.JOB_SITES = saved.jobSites;
  fs.rmSync(dir, { recursive: true, force: true });
  vi.resetModules();
});

const loadUrls = async (): Promise<string[]> => {
  vi.resetModules();
  const { loadSiteConfigs } = await import('#src/sites.js');
  return loadSiteConfigs().map((site) => site.url);
};

const writeSettings = (settings: Record<string, unknown>): void => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'settings.jsonc');
  fs.writeFileSync(file, `// the dashboard's file\n${JSON.stringify(settings, null, 2)}\n`);
  process.env.SETTINGS_FILE = file;
};

describe('the job sites the fetcher walks', () => {
  it('come from settings.jsonc, in order, past comments and blank lines', async () => {
    writeSettings({
      JOB_SITES: [
        '// Boards that need no login.',
        'https://a.example/jobs',
        '',
        '// https://off.example/jobs',
        '  https://b.example/jobs?q=react  ',
      ],
    });

    expect(await loadUrls()).toEqual(['https://a.example/jobs', 'https://b.example/jobs?q=react']);
  });

  it('come from JOB_SITES set in the environment, over the file', async () => {
    writeSettings({ JOB_SITES: ['https://file.example/jobs'] });
    process.env.JOB_SITES = 'https://env.example/jobs';

    expect(await loadUrls()).toEqual(['https://env.example/jobs']);
  });

  // A hand edit to the file never met the check a save applies.
  it('leave out a line that is not a web address, and say which', async () => {
    writeSettings({
      JOB_SITES: [
        'https://a.example/jobs // flaky',
        'file:///etc/passwd',
        'https://b.example/jobs',
      ],
    });

    expect(await loadUrls()).toEqual(['https://b.example/jobs']);
    const { log } = await import('@jobbot/core/debug');
    expect(log).toHaveBeenCalledWith(
      '[sites] Skipped line 1, not a web address: https://a.example/jobs // flaky',
      'warn',
    );
    expect(log).toHaveBeenCalledWith(
      '[sites] Skipped line 2, not a web address: file:///etc/passwd',
      'warn',
    );
  });

  it('are the default boards while nothing sets them', async () => {
    const { DEFAULT_JOB_SITES } = await import('@jobbot/core/default-job-sites');
    const { getSiteLines } = await import('@jobbot/core/job-site-lines');

    const urls = await loadUrls();
    expect(urls.length).toBeGreaterThan(0);
    expect(urls).toEqual(getSiteLines(DEFAULT_JOB_SITES).map((line) => line.text));
  });
});
