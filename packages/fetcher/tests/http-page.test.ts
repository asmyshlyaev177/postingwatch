import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPageHttp } from '#src/http-page.js';

const serve = (body: Uint8Array<ArrayBuffer>, contentType: string) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { headers: { 'Content-Type': contentType } })),
  );

const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const PAGE =
  '<html><head><title>Informática</title></head><body><p>Híbrido em Lisboa</p></body></html>';

describe('fetchPageHttp', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('decodes a page in the charset its <meta> names when the header names none', async () => {
    const page = PAGE.replace('<head>', '<head><meta charset="ISO-8859-1">');
    serve(latin1(page), 'text/html');

    const { title, text, html } = await fetchPageHttp('https://example.com/1');

    expect(title).toBe('Informática');
    expect(text).toContain('Híbrido em Lisboa');
    expect(html).toContain('Híbrido em Lisboa');
  });

  it('takes the header charset over the <meta>', async () => {
    const page = PAGE.replace('<head>', '<head><meta charset="utf-8">');
    serve(latin1(page), 'text/html; charset=windows-1252');

    expect((await fetchPageHttp('https://example.com/1')).title).toBe('Informática');
  });

  it('reads UTF-8 when nothing names a charset, or names one it does not know', async () => {
    serve(new TextEncoder().encode(PAGE), 'text/html');
    expect((await fetchPageHttp('https://example.com/1')).title).toBe('Informática');

    serve(new TextEncoder().encode(PAGE), 'text/html; charset=x-unknown');
    expect((await fetchPageHttp('https://example.com/1')).title).toBe('Informática');
  });
});
