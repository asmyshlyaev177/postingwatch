// The one real fetch each distro runs: the developer's own settings.jsonc, its sites cut to one
// LinkedIn search and the Google sweep, against the live boards, with every notifier off.
import fs from 'node:fs';
import path from 'node:path';

/** What `pnpm start` runs, matched on its command line. The brackets keep pkill from matching its own
 *  command line, which carries the pattern. */
export const START_PATTERN = '[s]cripts/run.mjs start';
export const STOP_POSTINGWATCH = `pkill -INT -f '${START_PATTERN}'`;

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

// The environment outranks settings.jsonc, so these win over whatever the copy says. JOB_SITES
// holds one URL per line.
const getOverrides = (sites: Record<RealSite, string>): Record<string, string> => ({
  JOB_SITES: `${sites.google}\n${sites.linkedin}`,
  TELEGRAM_ENABLED: 'false',
  EMAIL_ENABLED: 'false',
  API_HOST: '127.0.0.1',
  SEARCH_MONITOR: '',
  // The developer's GPU container mode needs Docker, which no guest has; the guest's own Brave is what an install must run.
  BROWSER_CONTAINER: 'off',
});

// The raw answers, each on one line, so a failure shows what the API said. 200 is the largest
// page the jobs route accepts (`jobsQuery` in packages/api/src/contract.ts). Node reads it from
// a file, so neither shell has to quote it.
const REPORT_JS = `const get = (p) => fetch("http://127.0.0.1:1356" + p).then((r) => r.text());
Promise.all([get("/api/site-health?days=0"), get("/api/jobs?limit=200&days=0")]).then(([health, jobs]) =>
  console.log("REPORT_HEALTH " + health.replace(/\\n/g, " ") + "\\nREPORT_JOBS " + jobs.replace(/\\n/g, " ")));`;

/** A bash script for the guest: fetch the settings copy, start PostingWatch, run one fetch, report. */
export const getRealFetchScript = (url: string, sites: Record<RealSite, string>): string => `
cd ~/postingwatch
if command -v curl >/dev/null; then curl -fsS ${url}/settings.jsonc -o settings.jsonc
else wget -qO settings.jsonc ${url}/settings.jsonc; fi
${Object.entries(getOverrides(sites))
  .map(([name, value]) => `export ${name}='${value.replaceAll("'", "'\\''")}'`)
  .join('\n')}
nohup pnpm start > ~/real-api.log 2>&1 &
# Health answers 200 while the API's store upkeep runs, and the fetcher refuses a starting API.
for i in $(seq 60); do pnpm exec node -e 'fetch("http://127.0.0.1:1356/api/health").then((r) => r.json()).then((h) => process.exit(h.starting === false ? 0 : 1), () => process.exit(1))' && break; sleep 2; done
pnpm fetcher > ~/real-fetch.log 2>&1
echo "FETCH_EXIT=$?"
tail -n 40 ~/real-fetch.log
# The Google sweep fills the tail; LinkedIn's own lines say what its listing showed.
grep -i linkedin ~/real-fetch.log | head -n 40
cat > ~/postingwatch-report.js <<'JS'
${REPORT_JS}
JS
pnpm exec node ~/postingwatch-report.js
${STOP_POSTINGWATCH}
`;

/** The same for Windows PowerShell, run in the desktop session. */
export const getWindowsRealFetchScript = (url: string, sites: Record<RealSite, string>): string => `
Set-Location (Join-Path $HOME 'postingwatch')
Invoke-WebRequest '${url}/settings.jsonc' -OutFile settings.jsonc -UseBasicParsing
${Object.entries(getOverrides(sites))
  // Windows has no empty variables: setting one to '' removes it. SEARCH_MONITOR, the only empty
  // one, names an xrandr output, which Windows ignores.
  .filter(([, value]) => value)
  .map(([name, value]) => `$env:${name} = '${value.replaceAll("'", "''")}'`)
  .join('\n')}
$api = Start-Process cmd.exe -ArgumentList '/c pnpm start > "%USERPROFILE%\\real-api.log" 2>&1' -WindowStyle Minimized -PassThru
# Health answers 200 while the API's store upkeep runs, and the fetcher refuses a starting API.
foreach ($i in 1..60) {
  try { if ((Invoke-RestMethod http://127.0.0.1:1356/api/health -TimeoutSec 5).starting -eq $false) { break } }
  catch {}
  Start-Sleep -Seconds 2
}
cmd.exe /c 'pnpm fetcher > "%USERPROFILE%\\real-fetch.log" 2>&1'
"FETCH_EXIT=$LASTEXITCODE"
Get-Content (Join-Path $HOME 'real-fetch.log') -Tail 40
Select-String -Path (Join-Path $HOME 'real-fetch.log') -Pattern linkedin | Select-Object -First 40 | ForEach-Object Line
$report = Join-Path $env:TEMP 'postingwatch-report.js'
Set-Content -Path $report -Value @'
${REPORT_JS}
'@
pnpm exec node $report
taskkill.exe /PID $api.Id /T /F | Out-Null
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
