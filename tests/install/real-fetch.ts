// The one real fetch each distro runs: the developer's own settings.jsonc, its sites cut to one
// LinkedIn search and the Google sweep, against the live boards, with every notifier off.
import fs from 'node:fs';
import path from 'node:path';

export const SETTINGS = path.resolve(import.meta.dirname, '..', '..', 'settings.jsonc');
const SITE_PATTERNS = {
  google: /^https:\/\/www\.google\.com\/search\?/,
  linkedin: /linkedin\.com\/jobs\/search/,
};

export type RealSite = keyof typeof SITE_PATTERNS;

/** The first Google and the first LinkedIn line of the developer's own JOB_SITES. */
export function getRealSites(settingsText: string): Record<RealSite, string> | null {
  const urls = [...settingsText.matchAll(/"(https:\/\/[^"]+)"/g)].map((match) => match[1] ?? '');
  const google = urls.find((url) => SITE_PATTERNS.google.test(url));
  const linkedin = urls.find((url) => SITE_PATTERNS.linkedin.test(url));
  return google && linkedin ? { google, linkedin } : null;
}

export const readRealSites = (): Record<RealSite, string> | null =>
  fs.existsSync(SETTINGS) ? getRealSites(fs.readFileSync(SETTINGS, 'utf8')) : null;

// The environment outranks settings.jsonc, so these win over whatever the copy says.
const getOverrides = (sites: Record<RealSite, string>): string =>
  [
    // One URL per line; a quoted "\n" would reach the fetcher as a backslash and an n.
    `export JOB_SITES='${sites.google}'$'\\n''${sites.linkedin}'`,
    'export TELEGRAM_ENABLED=false EMAIL_ENABLED=false API_HOST=127.0.0.1 SEARCH_MONITOR=',
  ].join('\n');

// The raw answers, each on one line, so a failure shows what the API said. 200 is the largest
// page the jobs route accepts (`jobsQuery` in packages/api/src/contract.ts).
const REPORT = `node -e '
const get = (p) => fetch("http://127.0.0.1:1356" + p).then((r) => r.text());
Promise.all([get("/api/site-health?days=0"), get("/api/jobs?limit=200&days=0")]).then(([health, jobs]) =>
  console.log("REPORT_HEALTH " + health.replace(/\\n/g, " ") + "\\nREPORT_JOBS " + jobs.replace(/\\n/g, " ")));'`;

/** A bash script for the guest: fetch the settings copy, start jobbot, run one fetch, report. */
export const getRealFetchScript = (url: string, sites: Record<RealSite, string>): string => `
cd ~/jobbot
if command -v curl >/dev/null; then curl -fsS ${url}/settings.jsonc -o settings.jsonc
else wget -qO settings.jsonc ${url}/settings.jsonc; fi
${getOverrides(sites)}
nohup pnpm start > ~/real-api.log 2>&1 &
for i in $(seq 60); do node -e 'fetch("http://127.0.0.1:1356/api/health").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' && break; sleep 2; done
pnpm fetcher > ~/real-fetch.log 2>&1
echo "FETCH_EXIT=$?"
tail -n 40 ~/real-fetch.log
${REPORT}
pkill -INT -f '[s]cripts/start.ts'
`;

export interface RealFetchReport {
  sites: Array<{ site: string; listing: { lastJobLinksAt?: string; wall?: unknown } | null }>;
  jobSites: string[];
}

const readLine = (output: string, tag: string): unknown => {
  const line = output.split('\n').find((l) => l.startsWith(`${tag} `));
  return line ? (JSON.parse(line.slice(tag.length + 1)) as unknown) : null;
};

export function parseReport(output: string): RealFetchReport {
  const health = readLine(output, 'REPORT_HEALTH') as RealFetchReport['sites'] | null;
  const jobs = readLine(output, 'REPORT_JOBS') as { items?: Array<{ site: string }> } | null;
  return { sites: health ?? [], jobSites: (jobs?.items ?? []).map((job) => job.site) };
}
