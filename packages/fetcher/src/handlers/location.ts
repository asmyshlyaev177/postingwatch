import * as cheerio from 'cheerio';

/** JSON-LD, then selectors and meta tags. Null means unknown, which is kept. */
export function parseLocationGeneric(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);

  let jsonLdLocation: string | null = null;

  $('script[type="application/ld+json"]').each((_, el) => {
    if (jsonLdLocation) return false;
    try {
      const raw: unknown = JSON.parse($(el).html() ?? '');
      const rawObj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
      const items: unknown[] = Array.isArray(raw)
        ? raw
        : Array.isArray(rawObj?.['@graph'])
          ? (rawObj['@graph'] as unknown[])
          : [raw];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const t = obj['@type'];
        if (t !== 'JobPosting' && !(Array.isArray(t) && (t as string[]).includes('JobPosting')))
          continue;
        // A TELECOMMUTE posting often omits jobLocation, leaving
        // applicantLocationRequirements as the country it is restricted to.
        const found =
          extractLocationString(obj.jobLocation) ??
          extractLocationString(obj.applicantLocationRequirements);
        if (found) {
          jsonLdLocation = found;
          return false;
        }
      }
    } catch {
      /* malformed JSON-LD — skip */
    }
  });

  if (jsonLdLocation) return jsonLdLocation;

  const selectors = [
    '[itemprop="jobLocation"]',
    '[data-testid*="location" i]',
    '[class*="location" i]',
    '[aria-label*="location" i]',
  ];
  for (const sel of selectors) {
    const text = $(sel).first().text().trim();
    if (text) return text.slice(0, 200);
  }

  return null;
}

function extractLocationString(loc: unknown): string | null {
  if (!loc) return null;
  if (typeof loc === 'string') return loc;
  if (Array.isArray(loc)) {
    for (const v of loc) {
      const s = extractLocationString(v);
      if (s) return s;
    }
    return null;
  }
  if (typeof loc === 'object') {
    const obj = loc as Record<string, unknown>;
    const addr = obj.address;
    if (addr && typeof addr === 'object') {
      const a = addr as Record<string, unknown>;
      const parts = [a.addressLocality, a.addressRegion, a.addressCountry]
        .map((v) => (typeof v === 'string' ? v : null))
        .filter((v): v is string => !!v);
      if (parts.length > 0) return parts.join(', ');
    }
    if (typeof obj.name === 'string') return obj.name;
  }
  return null;
}
