/**
 * The companies that ship Alex's open-source libraries — a list you can open
 * with "I maintain the library you ship in production", which nobody else in a
 * pile of applicants can.
 *
 * Two sources, neither sufficient alone:
 *
 * 1. The dependency graph (`/network/dependents`) — the real list, 20k+ repos
 *    for react-horizontal-scrolling-menu. Scraped from HTML, there being no API,
 *    and cheap to filter: each row carries the owner's hovercard type and star
 *    count inline, so separating organizations from people costs no API calls.
 * 2. Code search for the package name inside `package.json` — narrower (1000
 *    results per query, indexed repos only) but catches repos the graph misses.
 *
 * Both feed one filter: keep Organization-owned repositories. A rough proxy for
 * "might hire", and it drops the tail of bootcamp exercises and side projects.
 *
 *   pnpm find-dependents
 *   pnpm find-dependents -- --min-stars 5 --max-pages 800
 *   pnpm find-dependents -- --packages state-in-url --source graph
 *
 * Auth from GITHUB_TOKEN, falling back to `gh auth token`.
 *
 * Private company repos are invisible here by definition — the heaviest users
 * of a popular library usually are — so absence from this list means nothing.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** npm package name -> the GitHub repo whose dependency graph to read. */
const PACKAGE_REPOS: Record<string, string> = {
  'react-horizontal-scrolling-menu': 'asmyshlyaev177/react-horizontal-scrolling-menu',
  'state-in-url': 'asmyshlyaev177/state-in-url',
  'test-proxy-recorder': 'asmyshlyaev177/test-proxy-recorder',
};

const DEFAULT_PACKAGES = ['react-horizontal-scrolling-menu', 'state-in-url'];

const OUT_DIR = path.join(process.cwd(), 'data');
const OUT_MD = path.join(OUT_DIR, 'library-dependents.md');
const OUT_JSON = path.join(OUT_DIR, 'library-dependents.json');

/** GitHub allows 30 authenticated code-search requests per minute. */
const SEARCH_DELAY_MS = 2_500;
/** Politeness delay between dependency-graph page scrapes. */
const GRAPH_DELAY_MS = 900;
/** Dependency-graph pages to walk per package (26 repos per page). */
const DEFAULT_MAX_PAGES = 250;
/** Concurrency for the plain REST calls (5000/hr budget, so this is safe). */
const ENRICH_CONCURRENCY = 6;
/** A repo untouched for this long is unlikely to lead anywhere. */
const MAX_REPO_AGE_MONTHS = 24;

/**
 * Bootcamps, universities and course assignments are the dominant noise in code
 * search for any popular frontend package — installed once for a lesson, never
 * shipped.
 *
 * "lab" is deliberately absent: it would filter out
 * `awslabs/performance-dashboard-on-aws`, the Amazon usage anchoring the résumé.
 *
 * Note the `\w*` suffixes. An earlier `\buniver\b` cannot match "University" —
 * `\b` demands a non-word character right after "univer", and the next one is
 * "s" — so every university club sailed through. Stems end in `\w*`, not `\b`.
 *
 * Also absent: "training", "workshop", "course", "learn". They read as
 * education but litter the descriptions of real companies, and edtech hires
 * frontend engineers like anyone else. `--include-noise` recovers the rest.
 */
const NOISE_PATTERNS =
  /\b(bootcamp\w*|academ\w*|school\w*|colleg\w*|univers\w*|curricul\w*|classroom\w*|student\w*|hackathon\w*|tutorial\w*|coursework|homework|assignment\w*|lesson\w*|undergrad\w*)\b/i;

type Repo = {
  full_name: string;
  html_url: string;
  description: string | null;
  homepage: string | null;
  stargazers_count: number;
  pushed_at: string;
  archived: boolean;
  fork: boolean;
  owner: { login: string; type: string; html_url: string };
};

type Org = {
  login: string;
  name: string | null;
  blog: string | null;
  location: string | null;
  email: string | null;
  description: string | null;
};

type Hit = {
  repo: Repo;
  org: Org | null;
  packages: string[];
  looksLikeNoise: boolean;
};

function token(): string {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    throw new Error(
      'No GitHub token. Set GITHUB_TOKEN, or run `gh auth login` so `gh auth token` works.',
    );
  }
}

const TOKEN = token();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function gh<T>(url: string): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'jobbot-find-dependents',
      },
    });

    if (res.ok) return (await res.json()) as T;

    // Secondary rate limit / abuse detection. Back off and retry.
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get('x-ratelimit-reset') ?? 0) * 1000;
      const retryAfter = Number(res.headers.get('retry-after') ?? 0) * 1000;
      const waitMs =
        retryAfter || (reset ? Math.max(reset - Date.now(), 0) : 0) || 30_000;
      console.warn(
        `  rate limited, waiting ${Math.ceil(waitMs / 1000)}s (attempt ${attempt + 1})`,
      );
      await sleep(Math.min(waitMs + 1_000, 120_000));
      continue;
    }

    if (res.status === 404) throw Object.assign(new Error('not found'), { code: 404 });

    throw new Error(`GitHub ${res.status} for ${url}: ${await res.text()}`);
  }
  throw new Error(`Gave up after repeated rate limits: ${url}`);
}

/**
 * The markup carries the owner's hovercard type and star count inline, which is
 * why this source is cheap — the company filter costs no API calls.
 */
const GRAPH_ROW =
  /data-hovercard-type="(user|organization)"[^>]*href="\/([^"/]+)"[^>]*>[^<]*<\/a>\s*\/\s*<a class="text-bold"[^>]*href="\/([^"]+)"[^>]*>([^<]+)<\/a>[\s\S]{0,900}?octicon-star[\s\S]{0,600}?<\/svg>\s*([\d,]+)/g;

type GraphHit = { fullName: string; ownerLogin: string; isOrg: boolean; stars: number };

/**
 * Follows the `dependents_after` cursor, returning organization-owned rows only
 * — personal repositories are the overwhelming majority and hire nobody.
 */
async function scrapeDependencyGraph(repo: string, maxPages: number): Promise<GraphHit[]> {
  const orgs: GraphHit[] = [];
  let url: string | null =
    `https://github.com/${repo}/network/dependents?dependent_type=REPOSITORY`;
  let page = 0;
  let seenRows = 0;

  while (url && page < maxPages) {
    page++;
    let html: string;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130 Safari/537.36' },
      });
      if (res.status === 429) {
        console.warn(`  page ${page}: rate limited, backing off 60s`);
        await sleep(60_000);
        continue;
      }
      if (!res.ok) {
        console.warn(`  page ${page}: HTTP ${res.status}, stopping`);
        break;
      }
      html = await res.text();
    } catch (err) {
      console.warn(`  page ${page} failed: ${(err as Error).message}`);
      break;
    }

    GRAPH_ROW.lastIndex = 0;
    let match: RegExpExecArray | null;
    let rowsOnPage = 0;
    while ((match = GRAPH_ROW.exec(html))) {
      rowsOnPage++;
      const [, type, ownerLogin, fullName, , stars] = match;
      if (type !== 'organization') continue;
      orgs.push({
        fullName,
        ownerLogin,
        isOrg: true,
        stars: Number(stars.replace(/,/g, '')),
      });
    }
    seenRows += rowsOnPage;

    if (page % 25 === 0 || rowsOnPage === 0) {
      console.log(`  page ${page}: ${seenRows} repos scanned, ${orgs.length} org-owned`);
    }
    if (rowsOnPage === 0) break;

    const next = html.match(
      /href="([^"]*dependents_after=[^"]+)"[^>]*>\s*Next\s*</,
    );
    url = next ? next[1].replace(/&amp;/g, '&') : null;
    await sleep(GRAPH_DELAY_MS);
  }

  console.log(`  ${seenRows} repos scanned over ${page} pages, ${orgs.length} org-owned`);
  return orgs;
}

/** Every repo whose package.json mentions `pkg`, up to the search cap. */
async function searchDependents(pkg: string): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const query = encodeURIComponent(`"${pkg}" filename:package.json`);

  for (let page = 1; page <= 10; page++) {
    const url = `https://api.github.com/search/code?q=${query}&per_page=100&page=${page}`;
    let data: { total_count: number; items: Array<{ repository: { full_name: string } }> };
    try {
      data = await gh(url);
    } catch (err) {
      console.warn(`  search page ${page} failed: ${(err as Error).message}`);
      break;
    }

    if (page === 1) {
      console.log(`  ${data.total_count} indexed package.json files mention ${pkg}`);
    }
    if (!data.items.length) break;

    for (const item of data.items) {
      const name = item.repository.full_name;
      const list = found.get(name) ?? [];
      if (!list.includes(pkg)) list.push(pkg);
      found.set(name, list);
    }

    if (data.items.length < 100) break;
    await sleep(SEARCH_DELAY_MS);
  }

  return found;
}

/** Run `worker` over `items` with bounded concurrency. */
async function mapPool<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        results[i] = await worker(items[i], i);
      }
    }),
  );
  return results;
}

function isStale(pushedAt: string): boolean {
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - MAX_REPO_AGE_MONTHS);
  return new Date(pushedAt) < cutoff;
}

function parseArgs() {
  const argv = process.argv.slice(2);
  const read = (flag: string) => {
    const i = argv.indexOf(flag);
    return i === -1 ? undefined : argv[i + 1];
  };
  const source = (read('--source') ?? 'both') as 'graph' | 'code' | 'both';
  return {
    minStars: Number(read('--min-stars') ?? 0),
    packages: (read('--packages') ?? DEFAULT_PACKAGES.join(',')).split(',').map((s) => s.trim()),
    includeNoise: argv.includes('--include-noise'),
    maxPages: Number(read('--max-pages') ?? DEFAULT_MAX_PAGES),
    source,
  };
}

async function main() {
  const { minStars, packages, includeNoise, maxPages, source } = parseArgs();

  console.log(`Finding dependents for: ${packages.join(', ')}`);
  console.log(`Source: ${source}\n`);

  const byRepo = new Map<string, string[]>();
  /** Stars harvested straight from the graph markup, so we can filter early. */
  const graphStars = new Map<string, number>();

  for (const pkg of packages) {
    console.log(`* ${pkg}`);

    if (source !== 'code') {
      const repo = PACKAGE_REPOS[pkg];
      if (!repo) {
        console.warn(`  no GitHub repo mapped for ${pkg}, skipping graph`);
      } else {
        const hits = await scrapeDependencyGraph(repo, maxPages);
        for (const hit of hits) {
          const list = byRepo.get(hit.fullName) ?? [];
          if (!list.includes(pkg)) list.push(pkg);
          byRepo.set(hit.fullName, list);
          graphStars.set(hit.fullName, hit.stars);
        }
      }
    }

    if (source !== 'graph') {
      const found = await searchDependents(pkg);
      for (const [repo, pkgs] of found) {
        const list = byRepo.get(repo) ?? [];
        byRepo.set(repo, [...new Set([...list, ...pkgs])]);
      }
      console.log(`  code search: ${found.size} unique repositories`);
      await sleep(SEARCH_DELAY_MS);
    }
    console.log('');
  }

  // The graph already told us each repo's star count, so drop the ones below
  // the threshold before spending an API call on them. On a library with 20k
  // dependents this is the difference between minutes and hours.
  const candidates = [...byRepo.keys()].filter((name) => {
    const stars = graphStars.get(name);
    return stars === undefined || stars >= minStars;
  });

  console.log(`Enriching ${candidates.length} repositories (of ${byRepo.size} found)...`);

  const repos = await mapPool(candidates, ENRICH_CONCURRENCY, async (name) => {
    try {
      return await gh<Repo>(`https://api.github.com/repos/${name}`);
    } catch {
      return null;
    }
  });

  // Organizations only: a company that might hire, rather than someone's
  // weekend project. Forks and archived repos are dead ends either way.
  const orgRepos = repos.filter(
    (r): r is Repo => !!r && r.owner.type === 'Organization' && !r.fork && !r.archived && !isStale(r.pushed_at),
  );

  console.log(`${orgRepos.length} are active, organization-owned repositories.`);

  const orgLogins = [...new Set(orgRepos.map((r) => r.owner.login))];
  console.log(`Fetching ${orgLogins.length} organization profiles...`);

  const orgList = await mapPool(orgLogins, ENRICH_CONCURRENCY, async (login) => {
    try {
      return await gh<Org>(`https://api.github.com/orgs/${login}`);
    } catch {
      return null;
    }
  });
  const orgs = new Map(orgList.filter((o): o is Org => !!o).map((o) => [o.login, o]));

  const hits: Hit[] = orgRepos
    .map((repo) => {
      const org = orgs.get(repo.owner.login);
      // Display name and description, not just the login: a university club
      // registers as `UW-IUGA`, where only the profile name ("University of
      // Washington Informatics Undergraduate Association") gives it away.
      const haystack = [
        repo.owner.login,
        repo.full_name,
        repo.description ?? '',
        org?.name ?? '',
        org?.description ?? '',
      ].join(' ');
      return {
        repo,
        org: org ?? null,
        packages: byRepo.get(repo.full_name) ?? [],
        looksLikeNoise: NOISE_PATTERNS.test(haystack),
      };
    })
    .filter((h) => h.repo.stargazers_count >= minStars)
    .filter((h) => includeNoise || !h.looksLikeNoise)
    .sort((a, b) => b.repo.stargazers_count - a.repo.stargazers_count);

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_JSON, JSON.stringify(hits, null, 2));

  const lines: string[] = [
    '# Companies shipping my libraries',
    '',
    `Generated ${new Date().toISOString().slice(0, 10)} by \`pnpm find-dependents\`.`,
    '',
    `Packages searched: ${packages.map((p) => `\`${p}\``).join(', ')}.`,
    `Organization-owned, non-fork, non-archived repos pushed within ${MAX_REPO_AGE_MONTHS} months` +
      (minStars ? `, at least ${minStars} stars` : '') +
      (includeNoise ? '' : ', education/tutorial repos filtered out') +
      '.',
    '',
    'These are outreach targets, not job applications. The opening line writes',
    'itself: they already run the code in production.',
    '',
    '| ★ | Organization | Repository | Uses | Location | Site |',
    '| --: | --- | --- | --- | --- | --- |',
  ];

  for (const h of hits) {
    const org = h.org;
    const orgName = org?.name || h.repo.owner.login;
    const site = org?.blog ? `[site](${org.blog})` : '';
    const loc = org?.location ?? '';
    lines.push(
      `| ${h.repo.stargazers_count} | [${orgName}](${h.repo.owner.html_url}) | [${h.repo.full_name}](${h.repo.html_url}) | ${h.packages.join(', ')} | ${loc} | ${site} |`,
    );
  }

  lines.push(
    '',
    '## How to use this',
    '',
    '1. Open the org page, find frontend engineers or the CTO.',
    '2. Check whether they are hiring at all before writing.',
    '3. Lead with the dependency, not with yourself:',
    '   *"You use react-horizontal-scrolling-menu in <repo>. I wrote and maintain it.',
    '   I am looking for my next role — worth a conversation?"*',
    '',
    'Skip anyone who only used it in a prototype. The point is relevance, not volume.',
  );

  writeFileSync(OUT_MD, lines.join('\n') + '\n');

  console.log(`\nWrote ${hits.length} companies:`);
  console.log(`  ${OUT_MD}`);
  console.log(`  ${OUT_JSON}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
