#!/usr/bin/env tsx
/**
 * Enumerates public Workday career sites and writes data/workday-tenants.json.
 *
 * Every tenant is `<tenant>.wd<N>.myworkdayjobs.com/<locale?>/<site>`, and the
 * CXS API needs both halves. Neither is discoverable from DNS: Workday serves
 * all tenants behind wildcard certificates (`*.wd5.myworkdayjobs.com`), so
 * certificate transparency lists 93 wildcards and no tenant. Common Crawl's
 * index does have them, because it crawled the pages themselves — one query
 * returns the host and the site slug together, already paired.
 *
 *   pnpm tsx scripts/discover-workday.ts [--no-verify] [--limit N] [--index ID]
 *
 * --no-verify skips the CXS probe (fast, but keeps dead slugs).
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const INDEX = process.env.CC_INDEX ?? 'CC-MAIN-2026-34';
const OUT = path.join(import.meta.dirname, '../data/workday-tenants.json');
const VERIFY_CONCURRENCY = 8;
const LOCALE = /^[a-z]{2}(-[A-Za-z]{2,4})?$/;
// Paths that are never a career-site slug.
const NOT_A_SITE = new Set(['robots.txt', 'sitemap.xml', 'favicon.ico', 'wday', 'assets']);

type Tenant = { host: string; site: string; total?: number };

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};

async function ccPageCount(index: string): Promise<number> {
  const url = `https://index.commoncrawl.org/${index}-index?url=*.myworkdayjobs.com%2F*&output=json&showNumPages=true`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Common Crawl index ${index} returned ${res.status}`);
  return (await res.json()).pages ?? 1;
}

/** Every crawled URL under the domain, as `host -> slug -> times seen`. */
async function collectCandidates(index: string): Promise<Map<string, Map<string, number>>> {
  const pages = await ccPageCount(index);
  const seen = new Map<string, Map<string, number>>();

  for (let page = 0; page < pages; page++) {
    const res = await fetch(
      `https://index.commoncrawl.org/${index}-index?url=*.myworkdayjobs.com%2F*&output=json&page=${page}`,
    );
    if (!res.ok) continue;
    for (const line of (await res.text()).split('\n')) {
      if (!line) continue;
      let url: URL;
      try {
        url = new URL(JSON.parse(line).url);
      } catch {
        continue;
      }
      const host = url.hostname.toLowerCase();
      if (!host.endsWith('.myworkdayjobs.com')) continue;
      const segments = url.pathname.split('/').filter(Boolean);
      if (LOCALE.test(segments[0] ?? '')) segments.shift();
      const site = segments[0];
      if (!site || site.includes('.') || NOT_A_SITE.has(site.toLowerCase())) continue;
      const slugs = seen.get(host) ?? new Map<string, number>();
      slugs.set(site, (slugs.get(site) ?? 0) + 1);
      seen.set(host, slugs);
    }
    process.stderr.write(`\rcommon crawl page ${page + 1}/${pages} — ${seen.size} hosts`);
  }
  process.stderr.write('\n');
  return seen;
}

/** A tenant can host several sites; the most-crawled one is the public board. */
function pickSites(seen: Map<string, Map<string, number>>): Tenant[] {
  return [...seen].map(([host, slugs]) => ({
    host,
    site: [...slugs].sort((a, b) => b[1] - a[1])[0][0],
  }));
}

async function verify(tenant: Tenant): Promise<Tenant | null> {
  const subdomain = tenant.host.split('.')[0];
  const url = `https://${tenant.host}/wday/cxs/${subdomain}/${tenant.site}/jobs`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ appliedFacets: {}, limit: 1, offset: 0, searchText: '' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const total: unknown = (await res.json())?.total;
    return typeof total === 'number' ? { ...tenant, total } : null;
  } catch {
    return null;
  }
}

async function verifyAll(tenants: Tenant[]): Promise<Tenant[]> {
  const queue = [...tenants];
  const live: Tenant[] = [];
  await Promise.all(
    Array.from({ length: VERIFY_CONCURRENCY }, async () => {
      for (let next = queue.pop(); next; next = queue.pop()) {
        const result = await verify(next);
        if (result) live.push(result);
        const done = tenants.length - queue.length;
        if (done % 50 === 0) process.stderr.write(`\rverified ${done}/${tenants.length}`);
      }
    }),
  );
  process.stderr.write('\n');
  return live;
}

const limit = Number(arg('--limit') ?? 0);
let tenants = pickSites(await collectCandidates(arg('--index') ?? INDEX));
if (limit > 0) tenants = tenants.slice(0, limit);

const live = process.argv.includes('--no-verify') ? tenants : await verifyAll(tenants);
live.sort((a, b) => (b.total ?? 0) - (a.total ?? 0));

await writeFile(OUT, `${JSON.stringify(live, null, 2)}\n`);
const openings = live.reduce((sum, t) => sum + (t.total ?? 0), 0);
console.log(`${live.length} live career sites, ${openings.toLocaleString()} openings → ${OUT}`);
