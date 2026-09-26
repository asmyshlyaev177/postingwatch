/**
 * Replays real detail URLs through their own handler, reporting which yield a
 * description long enough to fingerprint. Needs `pnpm start-browser`.
 *
 *   pnpm tsx scripts/check-handlers.ts          # URLs whose fingerprint was dropped
 *   pnpm tsx scripts/check-handlers.ts --last   # every position in the newest run
 *   pnpm tsx scripts/check-handlers.ts <url> [url…]
 */
import fs from 'node:fs';
import path from 'node:path';
import { forEachPageParallel } from '@jobbot/fetcher/browser';
import { getHandler } from '@jobbot/fetcher/handlers/index';
import { waitForDetailContentDefault } from '@jobbot/fetcher/handlers/wait-content';
import type { SiteHandler } from '@jobbot/fetcher/handlers/index';
import { config } from '@jobbot/core/config';

const SIMHASH_MIN_CHARS = 200;
const WORKERS = 4;
const DATA_DIR = path.join(import.meta.dirname, '../data');
const HANDLERS_DIR = path.join(import.meta.dirname, '../src/handlers');
const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

// SiteHandler carries no name and the registry is private, so identity against
// the module exports is the only way to report which handler a URL resolved to.
async function handlerNames(): Promise<Map<object, string>> {
  const names = new Map<object, string>();
  for (const file of fs.readdirSync(HANDLERS_DIR).filter((f) => f.endsWith('.ts'))) {
    const mod: Record<string, unknown> = await import(path.join(HANDLERS_DIR, file));
    for (const [exportName, value] of Object.entries(mod)) {
      if (value && typeof value === 'object' && exportName.endsWith('Handler')) {
        names.set(value, exportName.replace(/Handler$/, ''));
      }
    }
  }
  return names;
}

type Row = {
  url: string;
  host: string;
  handler: string;
  descLen: number;
  title: string;
  company: string;
  error?: string;
};

function logFiles(): string[] {
  return fs
    .readdirSync(DATA_DIR)
    .filter((f) => f.startsWith('debug-') && f.endsWith('.log'))
    .sort();
}

function urlsForEvent(files: string[], event: string): string[] {
  const urls = new Set<string>();
  for (const f of files) {
    for (const line of fs.readFileSync(path.join(DATA_DIR, f), 'utf8').split('\n')) {
      if (!line) continue;
      let rec: { event?: string; url?: string };
      try {
        rec = JSON.parse(line) as typeof rec;
      } catch {
        continue;
      }
      if (rec.event === event && rec.url) urls.add(rec.url);
    }
  }
  return [...urls];
}

// Mirrors scraper.ts runDetailFetch: the browser branch keeps the handler's
// hydration waits, or a late-rendering site reads as thin for want of them.
async function runGroup(
  handler: SiteHandler,
  handlerName: string,
  urls: string[],
  onRow: (row: Row) => void,
): Promise<void> {
  const record = (url: string, html: string, err?: string) => {
    const parsed = err ? {} : (handler.parseDetailPage?.(html, url) ?? {});
    onRow({
      url,
      host: new URL(url).hostname,
      handler: handlerName,
      descLen: (parsed.description ?? '').length,
      title: parsed.title ?? '',
      company: parsed.company ?? '',
      error: err,
    });
  };

  if (handler.fetchDetailContent) {
    for (const url of urls) {
      try {
        const content = await handler.fetchDetailContent(url);
        if (content) record(url, content.html);
        else record(url, '', 'fetchDetailContent returned null');
      } catch (err) {
        record(url, '', err instanceof Error ? err.message : String(err));
      }
    }
    return;
  }

  if (handler.httpFetchDetail) {
    for (const url of urls) {
      try {
        const res = await fetch(url, { headers: HTTP_HEADERS });
        record(url, await res.text());
      } catch (err) {
        record(url, '', err instanceof Error ? err.message : String(err));
      }
    }
    return;
  }

  const fetched = new Set<string>();
  await forEachPageParallel(
    urls,
    WORKERS,
    2000,
    async (url, _text, meta) => {
      fetched.add(url);
      record(url, meta.html ?? '');
    },
    handler.networkIdleTimeoutMs,
    handler.waitForDetailContent ?? waitForDetailContentDefault,
    handler.humanInput,
    handler.skipDetailNetworkIdle,
    handler.clearSessionBeforeFetch,
    handler.detailFetchRetries,
  );
  // forEachPageParallel drops a page it could not open rather than reporting it.
  for (const url of urls) if (!fetched.has(url)) record(url, '', 'fetch failed / no callback');
}

const HANDLER_NAMES = await handlerNames();

async function runAll(urls: string[]): Promise<Row[]> {
  const groups = new Map<SiteHandler, string[]>();
  for (const url of urls) {
    const h = getHandler(url);
    groups.set(h, [...(groups.get(h) ?? []), url]);
  }

  const rows: Row[] = [];
  let done = 0;
  for (const [handler, groupUrls] of groups) {
    const name = HANDLER_NAMES.get(handler) ?? 'unknown';
    await runGroup(handler, name, groupUrls, (row) => {
      rows.push(row);
      done++;
      const mark = row.error ? 'ERR ' : row.descLen >= SIMHASH_MIN_CHARS ? 'ok  ' : 'THIN';
      process.stderr.write(
        `[${String(done).padStart(3)}/${urls.length}] ${mark} ${String(row.descLen).padStart(6)}  ${name.padEnd(16)} ${row.url}\n`,
      );
    });
  }
  return rows;
}

const args = process.argv.slice(2);
const explicit = args.filter((a) => a.startsWith('http'));
const files = logFiles();
const urls = explicit.length
  ? explicit
  : args.includes('--last')
    ? urlsForEvent(files.slice(-1), 'scraperPositionText')
    : urlsForEvent(files, 'scraperSkipSimhashStore');

if (urls.length === 0) {
  console.error('No URLs found.');
  process.exit(1);
}

console.error(
  `Checking ${urls.length} URLs (browser: ${config.chromeUserDataDir ? 'profile set' : 'default'})\n`,
);
const rows = await runAll(urls);

const byHost = new Map<string, Row[]>();
for (const r of rows) byHost.set(r.host, [...(byHost.get(r.host) ?? []), r]);

console.log(
  `\n${'host'.padEnd(44)} ${'handler'.padEnd(20)} ${'n'.padStart(3)} ${'hashed'.padStart(6)} ${'thin'.padStart(4)} ${'err'.padStart(4)}`,
);
const sorted = [...byHost.entries()].sort((a, b) => b[1].length - a[1].length);
for (const [host, hostRows] of sorted) {
  const hashed = hostRows.filter((r) => !r.error && r.descLen >= SIMHASH_MIN_CHARS).length;
  const thin = hostRows.filter((r) => !r.error && r.descLen < SIMHASH_MIN_CHARS).length;
  const err = hostRows.filter((r) => r.error).length;
  console.log(
    `${host.padEnd(44)} ${hostRows[0].handler.padEnd(20)} ${String(hostRows.length).padStart(3)} ${String(hashed).padStart(6)} ${String(thin).padStart(4)} ${String(err).padStart(4)}`,
  );
}

const hashed = rows.filter((r) => !r.error && r.descLen >= SIMHASH_MIN_CHARS);
const thin = rows.filter((r) => !r.error && r.descLen < SIMHASH_MIN_CHARS);
const errored = rows.filter((r) => r.error);
console.log(
  `\n${hashed.length}/${rows.length} fingerprinted, ${thin.length} thin, ${errored.length} fetch errors`,
);

if (thin.length) {
  console.log('\n── thin (no description → hashed from raw page text) ──');
  for (const r of thin) console.log(`  ${String(r.descLen).padStart(5)}  ${r.url}`);
}
if (errored.length) {
  console.log('\n── fetch errors ──');
  for (const r of errored) console.log(`  ${r.url}\n         ${r.error}`);
}

const outPath = path.join(DATA_DIR, 'check-handlers.json');
fs.writeFileSync(outPath, JSON.stringify(rows, null, 1));
console.log(`\nfull results: ${outPath}`);
