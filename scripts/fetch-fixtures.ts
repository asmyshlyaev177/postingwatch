/**
 * Saves each monitored site's live rendered HTML, scrubbed, to
 * packages/fetcher/tests/fixtures/<name>.html: `pnpm fetch-fixtures`, with a CDP browser up.
 */

import fs from 'node:fs';
import path from 'node:path';
import { extractPageContent } from '@postingwatch/fetcher/browser';
import { getHandler } from '@postingwatch/fetcher/handlers/index';
import { scrubFixture } from './scrub-fixtures.js';

const FIXTURES_DIR = path.join(import.meta.dirname, '../packages/fetcher/tests/fixtures');

/** List pages to capture. Each entry becomes <name>-list.html beside the other fixtures. */
const LIST_TARGETS: Array<{ name: string; url: string; waitMs?: number }> = [
  {
    name: 'greenhouse',
    url: 'https://my.greenhouse.io/jobs?query=react&date_posted=past_five_days&work_type[]=remote',
    waitMs: 3000,
  },
  {
    name: 'indeed',
    url: 'https://www.indeed.com/jobs?q=react+developer&l=Remote&fromage=7&sort=date',
    waitMs: 3000,
  },
  {
    name: 'workable',
    url: 'https://jobs.workable.com/search?query=React&workplace=remote&day_range=7',
    waitMs: 3000,
  },
  {
    name: 'ycombinator',
    url: 'https://www.ycombinator.com/jobs',
    waitMs: 2000,
  },
  {
    name: 'builtin',
    url: 'https://builtin.com/jobs/remote/engineering/software-engineering?search=Frontend&daysSinceUpdated=7&skills=React&allLocations=true',
    waitMs: 3000,
  },
  {
    name: 'startup',
    url: 'https://startup.jobs/react-jobs?remote=true&since=7d',
    waitMs: 2000,
  },
  {
    name: 'weworkremotely',
    url: 'https://weworkremotely.com/categories/remote-front-end-programming-jobs',
    waitMs: 2000,
  },
  {
    name: 'dice',
    url: 'https://www.dice.com/jobs?q=react%20developer&location=Remote&filters.postedDate=ONE',
    waitMs: 4500,
  },
];

async function fetchPage(name: string, url: string, waitMs = 2000): Promise<string> {
  const handler = getHandler(url);
  const { html, links } = await extractPageContent(url, 'body', waitMs, handler);
  console.log(`  ✓ ${name} (${html.length} bytes, ${links.length} links)`);
  return html;
}

async function main() {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });

  // ── List pages ──────────────────────────────────────────────────────────────
  console.log('\n── List pages ─────────────────────────────────────────────────');
  for (const target of LIST_TARGETS) {
    console.log(`Fetching ${target.name}-list …`);
    try {
      const html = await fetchPage(`${target.name}-list`, target.url, target.waitMs);
      fs.writeFileSync(
        path.join(FIXTURES_DIR, `${target.name}-list.html`),
        scrubFixture(html).text,
      );

      // Auto-discover the first job URL and fetch a detail page for it
      const handler = getHandler(target.url);
      const jobUrls = handler.parseListPageLinks?.(html) ?? [];
      if (jobUrls.length > 0) {
        const detailUrl = jobUrls[0];
        console.log(`Fetching ${target.name}-detail → ${detailUrl.slice(0, 80)} …`);
        try {
          const detailHtml = await fetchPage(`${target.name}-detail`, detailUrl, 2000);
          // Annotate the fixture with the source URL so tests can reference it
          const annotated = `<!-- source: ${detailUrl} -->\n${detailHtml}`;
          fs.writeFileSync(
            path.join(FIXTURES_DIR, `${target.name}-detail.html`),
            scrubFixture(annotated).text,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`  ✗ detail failed: ${msg}`);
        }
      } else {
        console.log(`  (no job URLs found in list — skipping detail fetch)`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`  ✗ failed: ${msg}`);
    }
  }
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
