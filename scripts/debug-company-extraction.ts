/**
 * Captures the RAW full-document HTML of a detail page — <head> and every
 * <script> included, so JSON-LD is visible.
 *
 *   tsx scripts/debug-company-extraction.ts <url>
 *
 * Needs a browser on port 9223 (`pnpm start-browser`).
 */

import * as cheerio from 'cheerio';
import CDP from 'chrome-remote-interface';

const url = process.argv[2];
if (!url) {
  console.error('Usage: tsx scripts/debug-company-extraction.ts <url>');
  process.exit(1);
}

const host = '127.0.0.1';
const port = 9223;

console.log(`\nFetching: ${url}\n`);

const target = await CDP.New({ host, port });
const c = await CDP({ host, port, target: target.id });
const { Page, Runtime, Network } = c;
await Promise.all([Page.enable(), Network.enable()]);

await Page.navigate({ url });

// Wait for load + a few extra seconds for SPA rendering
await Page.loadEventFired().catch(() => {});
await new Promise((r) => setTimeout(r, 5000));

// Get raw full-document HTML (includes <head> with JSON-LD)
const { result } = await Runtime.evaluate({
  expression: 'document.documentElement.outerHTML',
  returnByValue: true,
});
const html = (result.value as string) ?? '';

await c.close();
await CDP.Close({ host, port, id: target.id });

if (!html) {
  console.error('No HTML returned');
  process.exit(1);
}

console.log(`HTML length: ${html.length} chars\n`);

const $ = cheerio.load(html);

// ── 1. JSON-LD ────────────────────────────────────────────────────────────────
console.log('=== JSON-LD JobPosting fields ===');
let foundJsonLd = false;
$('script[type="application/ld+json"]').each((_, el) => {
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
      foundJsonLd = true;
      console.log('  @type:', t);
      console.log('  title:', obj.title);
      console.log('  datePosted:', obj.datePosted);
      const org = obj.hiringOrganization;
      if (org && typeof org === 'object') {
        const o = org as Record<string, unknown>;
        console.log('  hiringOrganization.name:', o.name);
      } else {
        console.log('  hiringOrganization: (missing)');
      }
    }
  } catch {
    /* skip malformed */
  }
});
if (!foundJsonLd) console.log('  (none found)');

// ── 2. Common selectors ───────────────────────────────────────────────────────
console.log('\n=== Selector candidates ===');
const candidates: Array<{ label: string; selector: string }> = [
  { label: 'og:site_name',                       selector: 'meta[property="og:site_name"]' },

  // LinkedIn
  { label: '[data-company-name]',                selector: '[data-company-name]' },
  { label: '.job-details-jobs-unified-top-card__company-name', selector: '.job-details-jobs-unified-top-card__company-name' },
  { label: '.jobs-unified-top-card__company-name', selector: '.jobs-unified-top-card__company-name' },
  { label: '.topcard__org-name-link',             selector: '.topcard__org-name-link' },

  // Greenhouse
  { label: '.company-name',                       selector: '.company-name' },

  // Workable
  { label: '[data-ui="company-name"]',            selector: '[data-ui="company-name"]' },
  { label: '.company--header h2',                 selector: '.company--header h2' },

  // Wellfound / generic ATS
  { label: 'h2.startup-name',                    selector: 'h2.startup-name' },
  { label: '.startup-header .name',               selector: '.startup-header .name' },

  // Generic
  { label: 'meta[name="author"]',                 selector: 'meta[name="author"]' },
  { label: '[class*="company"][class*="name"]',   selector: '[class*="company"][class*="name"]' },
];

for (const { label, selector } of candidates) {
  const el = $(selector).first();
  if (!el.length) continue;
  const val = (el.attr('content') ?? el.text()).replace(/\s+/g, ' ').trim();
  if (val) console.log(`  ${label.padEnd(52)} → "${val.slice(0, 80)}"`);
}

// ── 3. Reference ─────────────────────────────────────────────────────────────
console.log('\n=== <title> ===');
console.log(' ', $('title').first().text().trim());
console.log('\n=== <h1> ===');
console.log(' ', $('h1').first().text().replace(/\s+/g, ' ').trim());

console.log('\nDone.');
process.exit(0);
