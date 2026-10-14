import { describe, it, expect, vi } from 'vitest';

// Written before the config is imported: it reads the settings file as it loads.
await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const file = `${process.env.TMPDIR ?? '/tmp'}/postingwatch-vite-${process.pid}.jsonc`;
  fs.writeFileSync(file, '// scratch\n{ "API_HOST": "0.0.0.0", "DASHBOARD_PORT": 4100 }\n');
  process.env.SETTINGS_FILE = file;
  delete process.env.API_HOST;
  delete process.env.DASHBOARD_PORT;
});

const { default: config } = await import('../vite.config.js');

describe('the dev server', () => {
  // Vite's string form sets `changeOrigin`: the API then sees the API's own Host under the
  // dev server's Origin, and refuses every socket as cross-origin.
  it('proxies the API sockets too, with the Host the browser sent', () => {
    const api = config.server?.proxy?.['/api'];
    expect(api).toMatchObject({ ws: true });
    expect(api).not.toHaveProperty('changeOrigin');
  });

  it('dials the API where settings.jsonc puts it, on loopback for a wildcard bind', () => {
    expect(config.server?.proxy?.['/api']).toMatchObject({ target: 'http://127.0.0.1:4100' });
  });
});
