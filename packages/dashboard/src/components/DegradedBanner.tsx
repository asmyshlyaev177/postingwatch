import { useState } from 'react';
import dayjs from 'dayjs';
import { AlertCircle } from 'lucide-react';
import type { DegradedSite } from '../api';
import { Button } from './ui/button';

const DISMISSED_KEY = 'postingwatch:health-dismissed';

const keyOf = (sites: DegradedSite[]): string =>
  sites
    .map((d) => d.site)
    .sort()
    .join(',');

function describe(site: DegradedSite): string {
  const parsed =
    site.reason === 'no-job-links' && site.lastLinks
      ? ` (page had ${site.lastLinks} links, none parsed as jobs)`
      : ' (page returned no links at all)';
  const worked = site.lastJobLinksAt
    ? `; last worked ${dayjs(site.lastJobLinksAt).fromNow()}`
    : '; never seen working';
  return parsed + worked;
}

/**
 * Sites whose handler has stopped yielding job links. The failure is silent —
 * the fetch succeeds and the site just quietly contributes nothing.
 */
export function DegradedBanner({ sites }: { sites: DegradedSite[] }) {
  // Dismissal is keyed by which sites are degraded, so it survives a reload but
  // a newly broken handler still surfaces.
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY) ?? '');
  const key = keyOf(sites);
  if (sites.length === 0 || key === dismissed) return null;

  function dismiss() {
    localStorage.setItem(DISMISSED_KEY, key);
    setDismissed(key);
  }

  return (
    <div className="shrink-0 px-6 py-3 border-b border-destructive/30 bg-destructive/10">
      <div className="flex items-start gap-2">
        <AlertCircle className="h-4 w-4 mt-0.5 shrink-0 text-destructive" />
        <div className="min-w-0 flex-1 text-sm">
          <div className="font-medium text-destructive">
            {sites.length} site{sites.length > 1 ? 's have' : ' has'} stopped returning job links —
            handler likely broken
          </div>
          <ul className="mt-1 space-y-0.5 text-muted-foreground">
            {sites.map((site) => (
              <li key={site.site}>
                <span className="font-mono">{site.site}</span> — no job links for{' '}
                <strong>{site.zeroRuns}</strong> consecutive fetch{site.zeroRuns > 1 ? 'es' : ''}
                {describe(site)}
              </li>
            ))}
          </ul>
        </div>
        <Button size="sm" variant="ghost" onClick={dismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}
