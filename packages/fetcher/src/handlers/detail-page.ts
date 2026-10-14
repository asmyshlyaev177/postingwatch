import * as cheerio from 'cheerio';
import { marked } from 'marked';
import { htmlToMarkdown } from '@postingwatch/core/html-markdown';
import { markdownToText } from '@postingwatch/core/markdown';

// cheerio's .text() fuses words across these in minified markup ("decisions.Mentor").
// That text only picks the element holding the posting; the description is its markdown.
const BLOCK_TAGS =
  'address,article,aside,blockquote,br,dd,div,dl,dt,fieldset,figcaption,figure,footer,' +
  'form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,tbody,td,tfoot,' +
  'th,thead,tr,ul';

// Only adds sibling text nodes, so selectors still match.
function insertBlockBreaks($: cheerio.CheerioAPI): void {
  $(BLOCK_TAGS).each((_, el) => {
    $(el).before(' ').after(' ');
  });
}

const textOf = (el: { text(): string }): string => el.text().replace(/\s+/g, ' ').trim();

/** A selected element's content as the markdown `JobFacts.description` holds. */
export const markdownOf = (el: { html(): string | null }): string =>
  htmlToMarkdown(el.html() ?? '');

// Tag-shaped only, so prose like "p95 < 300ms" is not mistaken for markup.
const HTML_TAG = /<\/?(?:br|p|div|span|ul|ol|li|strong|em|h[1-6]|table|tr|td)\b[^>]*>/i;

/** Markdown for a JSON-LD description, which a board writes as HTML or as plain text. */
export function descriptionMarkdown(html: string): string {
  if (!html) return '';
  // LinkedIn's JSON-LD holds HTML-escaped HTML, so one decode leaves the markup as
  // literal text: "law.<br><br>If" would reach the description as it stands.
  const $ = cheerio.load(html);
  $('script,style,noscript').remove();
  const decoded = $.root().text();
  if (HTML_TAG.test(decoded)) return htmlToMarkdown(decoded);
  if (HTML_TAG.test(html)) return htmlToMarkdown(html);
  // Text with no markup is mostly markdown (remotejobs.org's "- " items, Phenom's "* " and "##"),
  // and read as HTML its line breaks fold into spaces. `breaks` keeps a single one too.
  return htmlToMarkdown(marked.parse(html, { async: false, breaks: true }));
}

/** Plain text with a line per block, for a page the fetcher builds itself. */
export const htmlToText = (html: string): string => markdownToText(descriptionMarkdown(html));

/**
 * The first selector matching enough text wins. A handler's own selectors come
 * first; the shared fallback list covers unknown sites.
 */
export function extractDescription(html: string, selectors: string[]): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  $('script,style,noscript').remove();
  insertBlockBreaks($);
  for (const sel of selectors) {
    const el = $(sel).first();
    if (el.length && textOf(el).length > 50) return markdownOf(el);
  }
  return null;
}

const MIN_PROSE_CHARS = 200;
const PROSE_CONTAINERS = 'div,section,article,main,td';
// Rejects board indexes and "/career/" landing pages, whose text is mostly links.
const MAX_LINK_DENSITY = 0.25;
const INNER_WRAPPER_RATIO = 0.9;

/** Description for pages with neither JSON-LD nor a known selector. */
export function extractProseBlock(html: string): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  $('script,style,noscript,nav,footer,header,form,aside').remove();
  insertBlockBreaks($);

  const candidates: Array<{ chars: number; el: ReturnType<typeof $> }> = [];
  $(PROSE_CONTAINERS).each((_, el) => {
    const $el = $(el);
    const chars = textOf($el).length;
    if (chars < MIN_PROSE_CHARS) return;
    const linkChars = $el
      .find('a')
      .toArray()
      .reduce((sum, a) => sum + textOf($(a)).length, 0);
    if (linkChars / chars > MAX_LINK_DENSITY) return;
    candidates.push({ chars, el: $el });
  });

  if (candidates.length === 0) return null;

  // Longest first, or a cookie-consent notice outranks the posting. Near-ties
  // are the same content nested, so the shortest of those is the inner wrapper.
  const longest = candidates.reduce((max, c) => Math.max(max, c.chars), 0);
  const inner = candidates
    .filter((c) => c.chars >= longest * INNER_WRAPPER_RATIO)
    .reduce((a, b) => (b.chars < a.chars ? b : a));
  return markdownOf(inner.el);
}

/**
 * Every match of every selector, for boards that split a posting across sibling
 * sections. Nested and duplicate matches are skipped, so selectors may overlap.
 */
export function extractDescriptionSections(html: string, selectors: string[]): string | null {
  if (!html) return null;
  const $ = cheerio.load(html);
  $('script,style,noscript').remove();
  insertBlockBreaks($);

  const collected = new Set<object>();
  const parts: string[] = [];
  for (const sel of selectors) {
    $(sel).each((_, el) => {
      const alreadyCovered =
        collected.has(el) ||
        $(el)
          .parents()
          .toArray()
          .some((p) => collected.has(p));
      if (alreadyCovered) return;
      collected.add(el);
      const md = markdownOf($(el));
      if (md) parts.push(md);
    });
  }

  const joined = parts.join('\n\n');
  return joined.length > 50 ? joined : null;
}

/**
 * The JSON-LD JobPosting most boards embed — the cleanest source, since it never
 * carries rendered header chrome. Top of the ladder in ./CLAUDE.md.
 */
export function parseDetailPageGeneric(html: string): {
  title?: string;
  company?: string;
  date?: string;
  description?: string;
} {
  if (!html) return {};
  const $ = cheerio.load(html);

  let date: string | undefined;
  let company: string | undefined;
  let title: string | undefined;
  let description: string | undefined;

  $('script[type="application/ld+json"]').each((_, el) => {
    if (date && company && title && description) return false;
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
        if (!date && typeof obj.datePosted === 'string') date = obj.datePosted;
        if (!title && typeof obj.title === 'string') title = obj.title.trim();
        if (!description && typeof obj.description === 'string') {
          description = descriptionMarkdown(obj.description);
        }
        if (!company) {
          const org = obj.hiringOrganization;
          if (org && typeof org === 'object') {
            const name = (org as Record<string, unknown>).name;
            if (typeof name === 'string' && name) company = name;
          }
        }
      }
    } catch {
      /* malformed JSON-LD — skip */
    }
  });

  return { date, company, title, description };
}
