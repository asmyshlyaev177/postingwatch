/** One page over plain HTTPS, as a browser would ask for it: the text for the gates, the HTML for the parsers. */
const HTTP_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

export async function fetchPageHttp(
  url: string,
): Promise<{ text: string; html: string; resolvedUrl: string; status: number; title: string }> {
  const res = await fetch(url, { headers: HTTP_FETCH_HEADERS });
  const rawHtml = await res.text();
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
