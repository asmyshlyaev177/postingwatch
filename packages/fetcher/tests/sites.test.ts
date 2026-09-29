import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Neither live config file is read; SITES_FILE is the only variable under test.
vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/jobbot-sites-${process.pid}`;
  process.env.ENV_FILE = `${dir}/none.env`;
  process.env.SETTINGS_FILE = `${dir}/none.jsonc`;
});

vi.mock('@jobbot/core/debug', () => ({ log: vi.fn() }));

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const cwd = process.cwd();
const savedSitesFile = process.env.SITES_FILE;
const dirs: string[] = [];

afterEach(() => {
  process.chdir(cwd);
  if (savedSitesFile === undefined) delete process.env.SITES_FILE;
  else process.env.SITES_FILE = savedSitesFile;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.resetModules();
});

describe('SITES_FILE', () => {
  it('reads a relative path from the repo root, whatever the working directory', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobbot-sites-'));
    dirs.push(dir);
    const file = path.join(dir, 'sites.jsonc');
    fs.writeFileSync(file, '// one board\n["https://example.com/jobs"]\n');
    process.env.SITES_FILE = path.relative(REPO_ROOT, file);
    process.chdir(os.homedir());

    vi.resetModules();
    const { loadSiteConfigs } = await import('#src/sites.js');

    expect(loadSiteConfigs().map((site) => site.url)).toEqual(['https://example.com/jobs']);
  });
});
