import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Set before core's config is imported, so the settings and the store lock land in a throwaway place.
const dir = vi.hoisted(() => {
  const root = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-startup-${process.pid}`;
  process.env.SETTINGS_FILE = `${root}/settings.jsonc`;
  process.env.DATA_DIR = `${root}/data`;
  delete process.env.BROWSER_CONTAINER;
  return root;
});
vi.mock('@postingwatch/core/debug', () => ({ log: vi.fn() }));
// What this machine can run is the fetcher's to test; here it is a machine with an AMD GPU.
const resolveContainerMode = vi.hoisted(() => vi.fn(async () => 'amd'));
vi.mock('@postingwatch/fetcher/browser-container-deps', () => ({ resolveContainerMode }));

import { config } from '@postingwatch/core/config';
import { readSettingsFile } from '@postingwatch/core/settings-file';
import { releaseStore } from '@postingwatch/core/store-lock';
import { prepareStore } from '#src/startup.js';

const settingsFile = path.join(dir, 'settings.jsonc');

beforeEach(() => fs.mkdirSync(path.join(dir, 'data'), { recursive: true }));
afterEach(() => releaseStore());
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the first start', () => {
  it('writes the settings with the container this machine can run, and runs with it at once', async () => {
    await prepareStore();

    expect(readSettingsFile(settingsFile).values).toMatchObject({
      BROWSER_CONTAINER: 'amd',
      MAX_AGE_DAYS: 3,
    });
    expect(config.browserContainer).toBe('amd');
  });

  it('leaves the file a later start finds as it is, the browser included', async () => {
    const edited = '{\n  // mine\n  "BROWSER_CONTAINER": "off"\n}\n';
    fs.writeFileSync(settingsFile, edited);

    await prepareStore();

    expect(fs.readFileSync(settingsFile, 'utf8')).toBe(edited);
  });
});
