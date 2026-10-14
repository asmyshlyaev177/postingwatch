/**
 * The site-health report in the terminal, off the facts every job keeps. A handler returning
 * the company blurb shows as a high title-missing share, one returning nothing as a high
 * no-desc share; packages/core/src/health/CLAUDE.md has the bands.
 *
 * --days defaults to MAX_AGE_DAYS, the dashboard's window (0: all time); --site lists the
 * loaded pages behind a row.
 *
 * @example pnpm handler-quality [--days N] [--site <name>]
 */
import { config } from '@postingwatch/core/config';
import { jobParseSignals } from '@postingwatch/core/health/parse-quality';
import type { JobSignals } from '@postingwatch/core/health/parse-quality';
import { siteReport } from '@postingwatch/core/health/site-report';
import type { SiteReport } from '@postingwatch/core/health/site-report';

const VERDICT: Record<string, string> = { true: ' ok ', false: 'MISS', null: ' ?  ' };

function argAfter(argv: string[], flag: string): string | undefined {
  const at = argv.indexOf(flag);
  return at === -1 ? undefined : argv[at + 1];
}

const share = (part: number, whole: number): string =>
  `${whole === 0 ? 0 : Math.round((part / whole) * 100)}%`.padStart(5);
const num = (x: number, width: number): string => String(Math.round(x)).padStart(width);

function printPostings(site: string, rows: JobSignals[], window: string): void {
  console.log(`${rows.length} loaded pages on ${site}, ${window}\n`);
  for (const r of rows) {
    console.log(
      `${num(r.id, 5)} ${VERDICT[String(r.titleInDescription)]} ` +
        `title=${num(r.titleChars, 3)} desc=${num(r.descriptionChars, 5)} text=${num(r.textChars, 5)}  ` +
        `${r.title.slice(0, 48).padEnd(48)} | ${r.descriptionHead}`,
    );
  }
}

function printSites(rows: SiteReport[], window: string): void {
  console.log(`site health, ${window}: shares over loaded pages, title-missing over judged\n`);
  console.log(
    `${'site'.padEnd(32)} ${'fetched'.padStart(7)} ${'unloaded'.padStart(8)} ${'loaded'.padStart(6)} ` +
      `${'no-desc'.padStart(7)} ${'title-missing'.padStart(13)} ${'judged'.padStart(6)} ` +
      `${'desc/text'.padStart(9)} ${'zero-runs'.padStart(9)}  problems`,
  );
  for (const r of rows) {
    const loaded = r.unparsed + r.parsed;
    console.log(
      `${r.site.padEnd(32)} ${num(r.total - r.statusOnly, 7)} ${num(r.unloaded, 8)} ${num(loaded, 6)} ` +
        `${share(r.unparsed, loaded).padStart(7)} ${share(r.titleMissing, r.judged).padStart(13)} ` +
        `${num(r.judged, 6)} ${r.medianDescriptionRatio.toFixed(2).padStart(9)} ` +
        `${(r.listing ? String(r.listing.zeroRuns) : '-').padStart(9)}  ${r.problems.join(', ')}`,
    );
  }
}

const argv = process.argv.slice(2);
const days = Number(argAfter(argv, '--days') ?? config.maxAgeDays);
if (!Number.isFinite(days) || days < 0) {
  console.error(`--days needs a count of days, 0 for all time; got '${argAfter(argv, '--days')}'`);
  process.exit(2);
}
const since = days === 0 ? 0 : Date.now() - days * 86_400_000;
const window = days === 0 ? 'all time' : `last ${days} days`;
const site = argAfter(argv, '--site');
if (site) printPostings(site, jobParseSignals(since, site), window);
else printSites(siteReport(since), window);
