/**
 * 1-3 detail pages per handler site, scrubbed, into packages/fetcher/tests/fixtures/locations/
 * <site>-detail-<n>.html, for writing location parsers. Skips sites needing auth or with a `none` detail source.
 */

import fs from 'node:fs';
import path from 'node:path';
import { extractPageContent } from '@postingwatch/fetcher/browser';
import { getHandler } from '@postingwatch/fetcher/handlers/index';
import { scrubFixture } from './scrub-fixtures.js';

const FIXTURES_DIR = path.join(import.meta.dirname, '../packages/fetcher/tests/fixtures/locations');

const TARGETS: Array<{ name: string; listUrl: string; waitMs?: number; max?: number }> = [
  {
    name: 'greenhouse',
    listUrl:
      'https://my.greenhouse.io/jobs?query=react&date_posted=past_five_days&work_type[]=remote',
    waitMs: 3000,
  },
  {
    name: 'indeed',
    listUrl: 'https://www.indeed.com/jobs?q=react+developer&l=Remote&fromage=7&sort=date',
    waitMs: 3000,
  },
  {
    name: 'workable',
    listUrl: 'https://jobs.workable.com/search?query=React&workplace=remote&day_range=7',
    waitMs: 3000,
  },
  {
    name: 'ycombinator',
    listUrl: 'https://www.ycombinator.com/jobs',
    waitMs: 2000,
  },
  {
    name: 'builtin',
    listUrl:
      'https://builtin.com/jobs/remote/engineering/software-engineering?search=Frontend&daysSinceUpdated=7&skills=React&allLocations=true',
    waitMs: 3000,
  },
  {
    name: 'startup',
    listUrl: 'https://startup.jobs/react-jobs?remote=true&since=7d',
    waitMs: 2000,
  },
  {
    name: '4dayweek',
    listUrl: 'https://4dayweek.io/remote-jobs/javascript',
    waitMs: 3000,
  },
  {
    name: 'wellfound',
    listUrl: 'https://wellfound.com/role/r/frontend-engineer',
    waitMs: 3000,
  },
  {
    name: 'workingnomads',
    listUrl: 'https://www.workingnomads.com/jobs?tag=react',
    waitMs: 3000,
  },
  {
    name: 'findwork',
    listUrl: 'https://findwork.dev/remote-react-jobs',
    waitMs: 3000,
  },
  {
    name: 'whoishiring',
    listUrl: 'https://whoishiring.io/search/216772/100/?keywords=react',
    waitMs: 3000,
  },
  {
    name: 'euremotejobs',
    listUrl: 'https://euremotejobs.com/',
    waitMs: 3000,
  },
];

async function main() {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });

  for (const target of TARGETS) {
    const max = target.max ?? 3;
    console.log(`\n── ${target.name} ──`);
    try {
      const handler = getHandler(target.listUrl);
      const { html } = await extractPageContent(
        target.listUrl,
        'body',
        target.waitMs,
        handler,
      );
      const jobUrls = (handler.parseListPageLinks?.(html) ?? []).slice(0, max);
      console.log(`  found ${jobUrls.length} job url(s)`);

      let i = 0;
      for (const detailUrl of jobUrls) {
        i++;
        console.log(`  → [${i}] ${detailUrl.slice(0, 100)}`);
        try {
          const { html: detailHtml } = await extractPageContent(
            detailUrl,
            'body',
            target.waitMs ?? 2000,
            handler,
          );
          const annotated = `<!-- source: ${detailUrl} -->\n${detailHtml}`;
          fs.writeFileSync(
            path.join(FIXTURES_DIR, `${target.name}-detail-${i}.html`),
            scrubFixture(annotated).text,
          );
          console.log(`    saved (${detailHtml.length} bytes)`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`    ✗ ${msg}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`  ✗ list fetch failed: ${msg}`);
    }
  }
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
