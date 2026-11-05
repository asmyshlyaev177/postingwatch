import { afterEach, describe, expect, it, vi } from 'vitest';

import { startBrowserContainer } from '#src/api.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

const answering = (response: Response) => {
  const fetch = vi.fn(async () => response);
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

describe('starting the browser container', () => {
  it('resolves on a 204 with no body', async () => {
    const fetch = answering(new Response(null, { status: 204 }));
    await expect(startBrowserContainer()).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(
      '/api/browser-container/start',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it("rejects with the API's error on a 409", async () => {
    answering(
      new Response(JSON.stringify({ error: 'The browser image is not built yet' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await expect(startBrowserContainer()).rejects.toThrow('The browser image is not built yet');
  });
});
