import { useId, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import {
  Activity,
  ChevronRight,
  FileCheck,
  FileQuestion,
  FileX,
  LogIn,
  TextSearch,
  Unplug,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { SITE_PROBLEMS } from '@jobbot/core/health/site-problems';
import type {
  FieldDrift,
  HandlerDrift,
  JobSignals,
  ListingWall,
  ParsedField,
  SampleKind,
  SiteHealth as Listing,
  SiteProblem,
  SiteReport,
} from '../api';
import { DAYS_OF_RANGE, useDashboardState } from '../hooks/useDashboardState';
import type { Range } from '../hooks/useDashboardState';
import { openSiteBrowser } from '../api';
import { useHandlerHealth, useSiteHealth } from '../hooks/useJobs';
import { percentOf, useSiteHealthRead } from '../hooks/useSiteHealthRead';
import { cn } from '../lib/utils';
import { RangeSelect } from './RangeSelect';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Modal } from './ui/modal';

dayjs.extend(relativeTime);

/** The API decides what fails; this only names each verdict. */
const PROBLEM_LABEL: Record<SiteProblem, string> = {
  [SITE_PROBLEMS.noJobLinks]: 'no job links',
  [SITE_PROBLEMS.listingStale]: 'listing stale',
  [SITE_PROBLEMS.authWall]: 'auth wall',
  [SITE_PROBLEMS.botWall]: 'bot wall',
  [SITE_PROBLEMS.pagesUnloaded]: 'pages not loading',
  [SITE_PROBLEMS.descriptionUnparsed]: 'description not parsed',
  [SITE_PROBLEMS.titleMissing]: 'title missing from description',
};

const PROBLEM_HINT: Record<SiteProblem, string> = {
  [SITE_PROBLEMS.noJobLinks]:
    'The listing page loads, but the handler parsed no job links from it for consecutive fetches: the listing markup likely changed.',
  [SITE_PROBLEMS.listingStale]:
    'No job links from this listing for days while other sites kept working: the fetch is walled or erroring, or the board is gone.',
  [SITE_PROBLEMS.authWall]:
    'The listing redirected to a login page, so the fetch read nothing from it. Open the site in the jobbot browser (the button under Walled listings), log in and close the browser; the next fetch that gets past clears this.',
  [SITE_PROBLEMS.botWall]:
    'The listing stayed behind a CAPTCHA the solver could not clear, so the fetch read nothing from it. Open the site in the jobbot browser (the button under Walled listings) and clear it by hand, or wait for the next fetch.',
  [SITE_PROBLEMS.pagesUnloaded]:
    'Many posting pages never loaded: a bot wall, a login shell or a not-found page. The fetch, not the handler.',
  [SITE_PROBLEMS.descriptionUnparsed]:
    "Many loaded pages had no description parsed: the handler's description selector no longer matches the markup.",
  [SITE_PROBLEMS.titleMissing]:
    'Many parsed descriptions hold no word of the title: the handler likely returns the company blurb instead of the posting.',
};

const SAMPLE_KINDS: SampleKind[] = ['unloaded', 'unparsed', 'titleMissing'];
const SAMPLE_LABEL: Record<SampleKind, string> = {
  unloaded: 'Pages that never loaded',
  unparsed: 'Loaded pages without a description',
  titleMissing: 'Descriptions without a title word',
};

/** Past this the badge reads "9+": two characters at most, so the button keeps one width. */
const MAX_BADGE_COUNT = 9;

const badgeOf = (n: number): string => (n > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : String(n));

const plural = (n: number, word: string): string => (n === 1 ? word : `${word}es`);

/** A parse problem shows its share: the number Mark read compares. */
const problemLabel = (site: SiteReport, problem: SiteProblem): string =>
  site.shares[problem] === undefined
    ? PROBLEM_LABEL[problem]
    : `${PROBLEM_LABEL[problem]} ${percentOf(site, problem)}%`;

function listingLine(listing: Listing | null): string {
  if (!listing) return 'Listing: not fetched by the scraper; its postings arrive submitted.';
  const worked = listing.lastJobLinksAt
    ? `last parsed job links ${dayjs(listing.lastJobLinksAt).fromNow()}`
    : 'never parsed a job link';
  if (listing.zeroRuns === 0) return `Listing: ${worked}.`;
  const links = listing.lastLinks ? ` (the last page had ${listing.lastLinks} links)` : '';
  return `Listing: ${worked}; ${listing.zeroRuns} ${plural(listing.zeroRuns, 'fetch')} in a row without one${links}.`;
}

interface MetricProps {
  icon: LucideIcon;
  value: string;
  hint: string;
  alert: boolean;
}

function Metric({ icon: Icon, value, hint, alert }: MetricProps) {
  return (
    <span
      title={hint}
      className={cn(
        'inline-flex items-center gap-1 tabular-nums',
        alert ? 'font-medium text-destructive' : 'text-muted-foreground',
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {value}
    </span>
  );
}

function Metrics({ site, unread }: { site: SiteReport; unread: SiteProblem[] }) {
  const isUnread = (problem: SiteProblem): boolean => unread.includes(problem);
  const fetched = site.total - site.statusOnly;
  if (site.total > 0 && fetched === 0) {
    return (
      <span
        className="text-muted-foreground"
        title="Every posting was a status-only submission: vouched for by the source, never parsed here."
      >
        status-only
      </span>
    );
  }
  return (
    <>
      <Metric
        icon={FileCheck}
        value={`${site.parsed}/${fetched}`}
        hint={`${site.parsed} of ${fetched} fetched postings had a description parsed`}
        alert={false}
      />
      <Metric
        icon={FileX}
        value={String(site.unloaded)}
        hint={`${site.unloaded} pages never loaded: bot walls, login shells, not-found pages`}
        alert={isUnread(SITE_PROBLEMS.pagesUnloaded)}
      />
      <Metric
        icon={FileQuestion}
        value={String(site.unparsed)}
        hint={`${site.unparsed} loaded pages had no description parsed: the handler's selector missed`}
        alert={isUnread(SITE_PROBLEMS.descriptionUnparsed)}
      />
      <Metric
        icon={TextSearch}
        value={`${site.titleMissing}/${site.judged}`}
        hint={`${site.titleMissing} of ${site.judged} judged descriptions hold no word of the title: likely the company blurb`}
        alert={isUnread(SITE_PROBLEMS.titleMissing)}
      />
    </>
  );
}

function Samples({ kind, rows }: { kind: SampleKind; rows: JobSignals[] }) {
  if (rows.length === 0) return null;
  return (
    <div>
      <div className="font-medium text-foreground">{SAMPLE_LABEL[kind]}</div>
      <ul className="mt-0.5 space-y-0.5">
        {rows.map((s) => (
          <li key={s.id} className="truncate">
            <a
              href={s.url}
              target="_blank"
              rel="noreferrer"
              className="text-primary hover:underline"
            >
              {s.title || s.url}
            </a>
            <span> · page text {s.textChars} chars</span>
            {s.descriptionHead && <span> · “{s.descriptionHead}…”</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A marked share's percent then, so a warning says how far it has risen. */
const readNote = (site: SiteReport, problem: SiteProblem, at: number | undefined): string =>
  at === undefined || site.shares[problem] === undefined ? '' : ` Marked read at ${at}%.`;

interface SiteRowProps {
  site: SiteReport;
  /** The problems still warning: new, or past the percent they were marked read at. */
  unread: SiteProblem[];
  readAt: (problem: SiteProblem) => number | undefined;
}

function SiteRow({ site, unread, readAt }: SiteRowProps) {
  const isUnread = (problem: SiteProblem): boolean => unread.includes(problem);
  return (
    <details className="group border-b border-border last:border-0">
      <summary
        className={cn(
          'flex cursor-pointer list-none items-baseline gap-3 px-4 py-2 text-xs hover:bg-muted/40',
          unread.length > 0 && 'bg-destructive/5',
        )}
      >
        {/* Inline, so the chevron centres on the name's letters however many lines follow. */}
        <span className="shrink-0">
          <ChevronRight className="inline h-3.5 w-3.5 text-muted-foreground transition-transform group-open:rotate-90" />
        </span>
        {/* Name, counts and problems wrap under one another when a line cannot hold them;
            the name's width lines the counts up across rows wherever it fits. */}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="w-56 max-w-full truncate font-mono">{site.site}</span>
          <span className="flex flex-wrap items-center gap-3">
            <Metrics site={site} unread={unread} />
            {site.listing && (
              <Metric
                icon={Unplug}
                value={String(site.listing.zeroRuns)}
                hint={`${site.listing.zeroRuns} consecutive fetches parsed no job links from the listing`}
                alert={isUnread(SITE_PROBLEMS.noJobLinks) || isUnread(SITE_PROBLEMS.listingStale)}
              />
            )}
          </span>
          <span className="ml-auto flex flex-wrap justify-end gap-1">
            {site.problems.map((p) => (
              <Badge key={p} variant={isUnread(p) ? 'destructive' : 'secondary'}>
                {problemLabel(site, p)}
              </Badge>
            ))}
          </span>
        </span>
      </summary>
      <div className="space-y-2 pb-3 pl-11 pr-4 text-xs text-muted-foreground">
        {site.problems.map((p) => (
          <p key={p}>
            <strong className={isUnread(p) ? 'text-destructive' : 'text-foreground'}>
              {PROBLEM_LABEL[p]}.
            </strong>{' '}
            {PROBLEM_HINT[p]}
            {readNote(site, p, readAt(p))}
          </p>
        ))}
        <p>{listingLine(site.listing)}</p>
        <p>
          {site.total} postings: {site.parsed} parsed, {site.unparsed} without a description,{' '}
          {site.unloaded} never loaded, {site.statusOnly} status-only. Median description{' '}
          {site.medianDescriptionChars} chars, {site.medianDescriptionRatio.toFixed(2)} of the page
          text.
        </p>
        {SAMPLE_KINDS.map((kind) => (
          <Samples key={kind} kind={kind} rows={site.samples[kind]} />
        ))}
      </div>
    </details>
  );
}

const WALL_PROBLEMS = new Set<SiteProblem>([SITE_PROBLEMS.authWall, SITE_PROBLEMS.botWall]);

/** Host and path say what the page is; the query carries a session and the way back. */
function pageOf(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    return host + pathname;
  } catch {
    return url;
  }
}

interface WallLineProps {
  site: string;
  wall: ListingWall;
  problem: SiteProblem;
  unread: boolean;
}

/** The API runs `pnpm start-browser` on the board's front page; the person logs in and closes it. */
function OpenSiteButton({ site }: { site: string }) {
  const open = useMutation({ mutationFn: () => openSiteBrowser(site) });
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <Button
        type="button"
        size="sm"
        className="gap-1.5 font-medium"
        onClick={() => open.mutate()}
        disabled={open.isPending}
      >
        <LogIn className="h-3.5 w-3.5" aria-hidden />
        {open.isPending ? 'Opening…' : 'Open in jobbot browser'}
      </Button>
      {open.isSuccess && <span>Opened. Log in there, then close the browser.</span>}
      {open.isError && <span className="text-destructive">{open.error.message}</span>}
    </span>
  );
}

function WallLine({ site, wall, problem, unread }: WallLineProps) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-mono text-foreground">{site}</span>
      <Badge variant={unread ? 'destructive' : 'secondary'}>{PROBLEM_LABEL[problem]}</Badge>
      <span>since {dayjs(wall.since).fromNow()}</span>
      {wall.landedUrl && (
        <span className="min-w-0 max-w-full truncate" title={wall.landedUrl}>
          {`landed on ${pageOf(wall.landedUrl)}`}
        </span>
      )}
      <OpenSiteButton site={site} />
    </li>
  );
}

interface WallsProps {
  sites: SiteReport[];
  unreadOf: (site: SiteReport) => SiteProblem[];
}

/** Apart from the rows because a person clears a wall, where the rest need a handler fix. */
function Walls({ sites, unreadOf }: WallsProps) {
  const headingId = useId();
  const walled = sites.flatMap((site) => {
    const wall = site.listing?.wall;
    const problem = site.problems.find((p) => WALL_PROBLEMS.has(p));
    return wall && problem ? [{ site, wall, problem }] : [];
  });
  if (walled.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="border-b border-border px-4 py-2.5 text-xs text-muted-foreground"
    >
      <h3 id={headingId} className="font-medium text-foreground">
        Walled listings
      </h3>
      <ul className="mt-1 space-y-1">
        {walled.map(({ site, wall, problem }) => (
          <WallLine
            key={site.site}
            site={site.site}
            wall={wall}
            problem={problem}
            unread={unreadOf(site).includes(problem)}
          />
        ))}
      </ul>
      <p className="mt-1.5">
        A fetch reads nothing from these until it gets past the wall. Open the board in the jobbot
        browser, log in or clear the check, then close the browser; from a terminal,{' '}
        <code className="whitespace-nowrap">pnpm start-browser &lt;url&gt;</code> does the same.
      </p>
    </section>
  );
}

const FIELD_LABEL: Record<ParsedField, string> = {
  company: 'company',
  posted: 'date posted',
  description: 'description',
  workType: 'work type',
  location: 'location',
};

function driftDetail(f: FieldDrift): string {
  const before =
    f.hitRate === null ? 'never parsed before' : `on ${Math.round(f.hitRate * 100)}% before`;
  return `${FIELD_LABEL[f.field]} missing from the last ${f.missed} pages over ${f.missedRuns} fetches (${before})`;
}

interface DriftLineProps {
  drift: HandlerDrift;
  isUnread: (field: ParsedField) => boolean;
}

function DriftLine({ drift, isUnread }: DriftLineProps) {
  // ISO times sort as text; the oldest streak dates the change.
  const since = drift.fields.map((f) => f.since).sort()[0];
  return (
    <li>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-mono text-foreground">{drift.handler}</span>
        {drift.fields.map((f) => (
          <Badge key={f.field} variant={isUnread(f.field) ? 'destructive' : 'secondary'}>
            {FIELD_LABEL[f.field]}
          </Badge>
        ))}
        <span>since {dayjs(since).fromNow()}</span>
      </div>
      <p>{drift.fields.map(driftDetail).join('; ')}.</p>
    </li>
  );
}

interface MarkupDriftProps {
  drifts: HandlerDrift[];
  isUnread: (handler: string, field: ParsedField) => boolean;
}

/** Apart from the rows: a board's markup is the handler's, whichever listings link to it. */
function MarkupDrift({ drifts, isUnread }: MarkupDriftProps) {
  const headingId = useId();
  if (drifts.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      className="border-b border-border px-4 py-2.5 text-xs text-muted-foreground"
    >
      <h3 id={headingId} className="font-medium text-foreground">
        Markup changed
      </h3>
      <ul className="mt-1 space-y-1.5">
        {drifts.map((drift) => (
          <DriftLine
            key={drift.handler}
            drift={drift}
            isUnread={(field) => isUnread(drift.handler, field)}
          />
        ))}
      </ul>
      <p className="mt-1.5">
        These fields stopped parsing fetch after fetch, so the board likely changed its markup and
        the handler needs a fix.
      </p>
    </section>
  );
}

/** `rows` counts the site rows and the drifted handlers; undefined while the report loads. */
function summaryOf(
  rows: number | undefined,
  failed: number,
  unread: number,
  error: Error | null,
): string {
  if (error) return error.message;
  if (rows === undefined) return 'Loading…';
  const summary = `${failed} of ${rows} handlers with problems`;
  if (unread === failed) return summary;
  return unread === 0 ? `${summary}, all read` : `${summary}, ${unread} unread`;
}

/** The site-health button and its dialog: one row per handler, the API's verdict on each. */
export function SiteHealth({ maxAgeDays }: { maxAgeDays: number | null }) {
  const { state } = useDashboardState();
  const [open, setOpen] = useState(false);
  // The dialog's window follows the list's until the reader picks one here.
  const [picked, setPicked] = useState<Range | null>(null);
  const range = picked ?? state.range;
  const { data: sites, error } = useSiteHealth(DAYS_OF_RANGE[range]);
  const { data: drifts } = useHandlerHealth();
  const { readAt, unreadOf, isDriftUnread, markRead } = useSiteHealthRead(range, sites, drifts);
  const failed = (sites?.filter((s) => s.problems.length > 0).length ?? 0) + (drifts?.length ?? 0);
  const unread =
    (sites?.filter((s) => unreadOf(s).length > 0).length ?? 0) +
    (drifts?.filter((h) => h.fields.some((f) => isDriftUnread(h.handler, f.field))).length ?? 0);

  return (
    <>
      <Button
        size="sm"
        variant={unread > 0 ? 'destructive' : 'ghost'}
        onClick={() => setOpen(true)}
        className="gap-1.5"
        title={error ? error.message : 'How each site handler is doing'}
      >
        <Activity className="h-3.5 w-3.5" />
        {/* A phone's header row needs the width for the run control; the name stays. */}
        <span className="max-sm:sr-only">Site health</span>
        {/* Laid out while empty too, so a count appearing mid-fetch never shifts the header. */}
        <span
          className={cn(
            'w-6 rounded-full text-center text-[10px] font-semibold',
            unread > 0 && 'bg-background/25',
          )}
        >
          {unread > 0 && badgeOf(unread)}
        </span>
      </Button>

      {open && (
        <Modal
          aria-label="Site health"
          onClose={() => setOpen(false)}
          className="w-[min(64rem,92vw)]"
        >
          {/* The close button stays beside the group rather than in it, so however the
              group wraps, it keeps the top-right corner. */}
          <div className="flex items-start gap-3 border-b border-border px-4 py-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
              <h2 className="text-sm font-semibold">Site health</h2>
              <RangeSelect
                value={range}
                onChange={setPicked}
                maxAgeDays={maxAgeDays}
                label="Site health window"
              />
              <span className="text-xs text-muted-foreground">
                {summaryOf(sites && sites.length + (drifts?.length ?? 0), failed, unread, error)}
              </span>
              {/* Disabled with nothing unread: marking again would only lower the percents. */}
              {failed > 0 && (
                <Button size="sm" variant="outline" onClick={markRead} disabled={unread === 0}>
                  Mark read
                </Button>
              )}
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setOpen(false)}
              aria-label="Close site health"
              className="shrink-0"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div className="max-h-[70vh] overflow-auto">
            {drifts && <MarkupDrift drifts={drifts} isUnread={isDriftUnread} />}
            {sites && <Walls sites={sites} unreadOf={unreadOf} />}
            {sites?.length === 0 && (
              <p className="px-4 py-6 text-center text-xs text-muted-foreground">
                No postings in this window.
              </p>
            )}
            {sites?.map((site) => (
              <SiteRow
                key={site.site}
                site={site}
                unread={unreadOf(site)}
                readAt={(problem) => readAt(site, problem)}
              />
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
