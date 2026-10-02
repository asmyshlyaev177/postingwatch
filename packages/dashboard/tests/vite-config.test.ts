import { describe, it, expect } from 'vitest';
import config from '../vite.config.js';

describe('the dev server', () => {
  // Vite's string form sets `changeOrigin`: the API then sees the API's own Host under the
  // dev server's Origin, and refuses every socket as cross-origin.
  it('proxies the API sockets too, with the Host the browser sent', () => {
    const api = config.server?.proxy?.['/api'];
    expect(api).toMatchObject({ ws: true });
    expect(api).not.toHaveProperty('changeOrigin');
  });
});
