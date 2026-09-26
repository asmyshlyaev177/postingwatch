/**
 * Mines data/debug-*.log (NDJSON) for real postings behind geo/remote drops,
 * joining each drop to the scraperPositionText record carrying its body.
 * Surfaces the phrasings the merged prompt was just changed for, so new fixture
 * cases come from production instead of being invented. Delete after use.
 */
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(import.meta.dirname, '../../data');
const bodies = new Map<string, string>();
const drops: { event: string; url: string; reason: string; title?: string; locations?: string[] }[] = [];

for (const f of fs.readdirSync(DIR).filter((f) => f.startsWith('debug-') && f.endsWith('.log'))) {
  for (const line of fs.readFileSync(path.join(DIR, f), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const url = String(j.url ?? '');
    if (j.event === 'scraperPositionText' && url && typeof j.text === 'string') {
      if ((j.text as string).length > (bodies.get(url)?.length ?? 0)) bodies.set(url, j.text as string);
    }
    if (
      (j.event === 'scraperGeoRestricted' ||
        j.event === 'scraperDropIsRemoteFalse' ||
        j.event === 'scraperDropIsRelevantFalse') &&
      url
    ) {
      drops.push({
        event: String(j.event),
        url,
        reason: String(j.reason ?? ''),
        title: j.title ? String(j.title) : undefined,
        locations: Array.isArray(j.locations) ? (j.locations as string[]) : undefined,
      });
    }
  }
}

// The phrasings this session's prompt edits target.
const PATTERNS: [string, RegExp][] = [
  ['carve-out', /\b(with the exception of|except(?: for)?|excluding|other than)\b/i],
  ['optional-hybrid', /\b(remote,? or hybrid|hybrid or remote|or hybrid if|remote or in[- ]office|whichever you prefer)\b/i],
  ['reloc-perk', /\b(relocation (assistance|package|support)|company[- ]provided housing|temporary housing)\b/i],
  ['region-hire', /\b(EMEA|APAC|LATAM|LatAm|CEE|CIS|Nordics|DACH)\b/],
  ['global-claim', /\b(work from anywhere|globally distributed|fully distributed|any timezone|anywhere in the world)\b/i],
  ['js-other-backend', /\b(vanilla javascript|jquery|hotwire|turbo|stimulus)\b/i],
];

const seen = new Set<string>();
const hits: { pat: string; d: (typeof drops)[0]; body: string }[] = [];
for (const d of drops) {
  const body = bodies.get(d.url);
  if (!body || body.length < 600 || seen.has(d.url)) continue;
  seen.add(d.url);
  for (const [name, re] of PATTERNS) {
    if (re.test(body)) hits.push({ pat: name, d, body });
  }
}

console.log(`bodies=${bodies.size}  drops=${drops.length}  matched=${hits.length}\n`);
const byPat = new Map<string, typeof hits>();
for (const h of hits) byPat.set(h.pat, [...(byPat.get(h.pat) ?? []), h]);
for (const [pat, list] of byPat) {
  console.log(`\n########## ${pat}  (${list.length})`);
  for (const h of list.slice(0, 6)) {
    const m = h.body.match(PATTERNS.find(([n]) => n === pat)![1]);
    const i = m ? h.body.indexOf(m[0]) : 0;
    console.log(`\n  [${h.d.event}] ${h.d.reason}${h.d.locations ? ' ' + JSON.stringify(h.d.locations) : ''}`);
    console.log(`  ${h.d.title ?? ''}  ${h.d.url.slice(0, 96)}`);
    console.log(`  …${h.body.slice(Math.max(0, i - 170), i + 190).replace(/\s+/g, ' ')}…`);
  }
}
