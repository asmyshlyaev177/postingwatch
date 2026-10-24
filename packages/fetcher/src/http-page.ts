/** One page over plain HTTPS, as a browser would ask for it: the text for the gates, the HTML for the parsers. */
export const HTTP_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

const CHARSET = /charset\s*=\s*["']?([\w-]+)/i;

// res.text() is always UTF-8; net-empregos serves ISO-8859-1 named only in a <meta> (2026-10-24).
async function readBody(res: Response): Promise<string> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Latin-1 maps every byte to one character, so the ASCII <meta> reads the same in any charset.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const meta = /<meta[^>]+charset[^>]*>/i.exec(head)?.[0] ?? '';
  const charset =
    CHARSET.exec(res.headers.get('content-type') ?? '')?.[1] ?? CHARSET.exec(meta)?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

export async function fetchPageHttp(
  url: string,
): Promise<{ text: string; html: string; resolvedUrl: string; status: number; title: string }> {
  const res = await fetch(url, { headers: HTTP_FETCH_HEADERS });
  const rawHtml = await readBody(res);
  const { load } = await import('cheerio');
  const $ = load(rawHtml);
  const title = $('title').first().text().trim();
  // parseDetailPage reads the JSON-LD, so it stays in the HTML — but the text is
  // extracted after stripping it, or its raw JSON leaks into the LLM input.
  $('script:not([type="application/ld+json"]),style,noscript,nav,footer,header').remove();
  // Full stripped HTML, not just body: parseDetailPage needs <head> metadata.
  const html = $.html();
  $('script').remove();
  const text = ($.root().text() ?? '')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 60_000);
  return { text, html, resolvedUrl: res.url ?? url, status: res.status, title };
}
