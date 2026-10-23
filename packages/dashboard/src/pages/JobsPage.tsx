import { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { AlertCircle, Settings as SettingsIcon } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import type { Job } from '../api';
import { daysOf, freshWindowOf, useDashboardState } from '../hooks/useDashboardState';
import { useHealth, useJobCounts, useJobList, useJobStream } from '../hooks/useJobs';
import { useReadIds } from '../hooks/useReadIds';
import { DATE_FONT, formatPosted } from '../lib/dates';
import { isFresh, isLikelyGhost } from '../list';
import { FROM_LIST, jobPath, SETTINGS_PATH } from '../routes';
import { DegradedBanner } from '../components/DegradedBanner';
import { BrowserViewLink } from '../components/BrowserViewLink';
import { FetchRun } from '../components/FetchRun';
import { GhostChip, StatusBadge } from '../components/JobStatus';
import { ListControls } from '../components/ListControls';
import { SiteHealth } from '../components/SiteHealth';
import { cn } from '../lib/utils';

dayjs.extend(relativeTime);

/** Typing settles before the API is asked. */
const DEBOUNCE_MS = 300;
/** Freshness is a moving window: unticked, a row stays highlighted long after it ages out. */
const FRESH_TICK_MS = 30_000;

/**
 * Each column's heading, which its cells repeat as `data-label` for the cards, and its grid
 * track. The title takes width first, up to 30rem; the URL gets what is left, down to 6rem.
 */
const COLUMNS = {
  site: { heading: 'Site', track: 'minmax(0, 8rem)' },
  title: { heading: 'Title', track: 'minmax(16rem, 30rem)' },
  url: { heading: 'URL', track: 'minmax(6rem, 1fr)' },
  company: { heading: 'Company', track: 'minmax(0, 10rem)' },
  posted: { heading: 'Posted', track: 'max-content' },
  // Room to wrap: a 70-character drop reason on one line widened a non-wrapping list to 1317px.
  status: { heading: 'Status', track: 'minmax(0, 12rem)' },
  seen: { heading: 'Seen', track: 'max-content' },
} as const;
type Column = keyof typeof COLUMNS;

const GRID_COLUMNS = Object.values(COLUMNS)
  .map((c) => c.track)
  .join(' ');
/** From lg up, a row is a subgrid of the list, so its cells line up with every other row's. */
const GRID_ROW = 'lg:col-span-full lg:grid lg:grid-cols-subgrid lg:items-center lg:px-4';

/** The title link's ::after covers its row, so a click anywhere on the row opens the job. */
const ROW_LINK =
  'after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring';
/** Above that cover, for what keeps its own click or tooltip; below the sticky header's z-10. */
const OVER_ROW_LINK = 'relative z-[1]';

/** An unread row's address is blue; once opened it greys out with the rest of the row, as visited links do. */
const UNREAD_LINK = 'text-primary';

/** On a card these lead and the address follows: under the title it took taps meant for the row. */
const CARD_LEAD = 'max-lg:-order-1';

/** On a card a cell is one line, led by its heading. */
const CARD_LINE =
  'max-lg:flex max-lg:items-baseline max-lg:gap-3 max-lg:py-0.5 max-lg:whitespace-normal max-lg:before:w-24 max-lg:before:shrink-0 max-lg:before:font-medium max-lg:before:uppercase max-lg:before:tracking-wide max-lg:before:text-muted-foreground max-lg:before:content-[attr(data-label)]';

export function JobsPage() {
  const { state } = useDashboardState();
  const { filter, search, range } = state;
  const fresh = freshWindowOf(state);
  const [q, setQ] = useState(search.trim());
  const days = daysOf(range, q);
  const [now, setNow] = useState(() => Date.now());
  const { isRead, markRead } = useReadIds();

  const { items, sentinelRef, hasNextPage, isLoading, error } = useJobList({ filter, q, days });
  const counts = useJobCounts(q, days);
  const health = useHealth();
  useJobStream(q);

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), FRESH_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      {/* On a narrow screen the controls wrap under the title. The subtitle takes only the
          space left, so it truncates instead of pushing them onto a second row. */}
      <header className="shrink-0 border-b border-border px-6 py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-sm font-semibold text-foreground">PostingWatch</h1>
        <p className="flex-1 truncate text-xs text-muted-foreground">
          Every posting the classifier saw, newest first
        </p>
        {/* min-w-0 here and on FetchRun lets the run status truncate; otherwise its full
            text sets the group's minimum width and pushes the buttons off a phone screen. */}
        <div className="ml-auto flex min-w-0 items-center gap-3">
          <BrowserViewLink />
          <FetchRun />
          <SiteHealth maxAgeDays={health?.maxAgeDays ?? null} />
          {error && (
            <span className="flex items-center gap-1 text-xs text-destructive">
              <AlertCircle className="h-3 w-3" />
              {error.message}
            </span>
          )}
          <Link
            to={SETTINGS_PATH}
            aria-label="Settings"
            className="inline-flex h-7 items-center rounded-md px-2 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            <SettingsIcon className="h-4 w-4" />
          </Link>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col">
        <DegradedBanner sites={health?.degraded ?? []} />

        <ListControls counts={counts} maxAgeDays={health?.maxAgeDays ?? null} />

        <div className="flex-1 overflow-auto">
          {isLoading ? (
            <div className="py-16 text-center text-muted-foreground text-sm">Loading…</div>
          ) : (
            // One breakpoint, where grid tracks can cut their content and table columns could not.
            // Roles spelled out: some browsers drop a table's semantics once its display changes.
            <table
              role="table"
              className="w-full text-xs max-lg:block lg:grid lg:gap-x-4"
              style={{ gridTemplateColumns: GRID_COLUMNS }}
            >
              <thead role="rowgroup" className="max-lg:hidden lg:contents">
                <tr
                  role="row"
                  className={cn(
                    'sticky top-0 z-10 border-b border-border bg-muted/80 text-left uppercase tracking-wide text-muted-foreground backdrop-blur-sm',
                    GRID_ROW,
                  )}
                >
                  {Object.values(COLUMNS).map(({ heading }) => (
                    <th key={heading} role="columnheader" className="py-3 font-medium">
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody role="rowgroup" className="divide-y divide-border max-lg:block lg:contents">
                {items.length === 0 ? (
                  <tr role="row" className={cn(GRID_ROW, 'max-lg:block')}>
                    <td
                      role="cell"
                      className="py-12 text-center text-muted-foreground lg:col-span-full"
                    >
                      No entries
                    </td>
                  </tr>
                ) : (
                  items.map((job) => (
                    <JobRow
                      key={job.id}
                      job={job}
                      read={isRead(job.id)}
                      isNew={isFresh(job, fresh, now)}
                      onOpen={markRead}
                    />
                  ))
                )}
              </tbody>
            </table>
          )}
          <div ref={sentinelRef} className="py-4 text-center text-[11px] text-muted-foreground">
            {hasNextPage ? 'Loading more…' : items.length > 0 ? 'End of list' : ''}
          </div>
        </div>
      </main>
    </>
  );
}

function JobRow({
  job,
  read,
  isNew,
  onOpen,
}: {
  job: Job;
  read: boolean;
  isNew: boolean;
  onOpen: (id: number) => void;
}) {
  const aliases = job.urls.filter((u) => u !== job.url);
  const { search } = useLocation();
  return (
    <tr
      role="row"
      className={cn(
        'relative hover:bg-muted/40 transition-colors max-lg:flex max-lg:flex-col max-lg:px-4 max-lg:py-2',
        GRID_ROW,
        read && 'text-muted-foreground',
        // Weight as well as tint: a row's age should not read by colour alone.
        isNew && 'bg-primary/5',
      )}
    >
      <Cell column="site" className={cn('text-muted-foreground truncate', CARD_LEAD)}>
        {job.site}
      </Cell>
      <Cell column="title" className={CARD_LEAD}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {isLikelyGhost(job) && (
            <GhostChip ghost={job.ghost} className={cn('shrink-0', OVER_ROW_LINK)} />
          )}
          {/* The query string rides along: the list reads its tab and search off it, and
              stays mounted under the job's page, where it would otherwise fall back to defaults. */}
          <Link
            to={{ pathname: jobPath(job.id), search }}
            state={FROM_LIST}
            onClick={() => onOpen(job.id)}
            className={cn(
              'truncate min-w-0',
              ROW_LINK,
              // The row is the link, so the title is set as text, bold until the job is opened.
              !read && 'font-semibold',
            )}
            title={job.title ?? job.url}
          >
            {job.title ?? job.url}
          </Link>
        </div>
      </Cell>
      <Cell column="url" className="text-muted-foreground">
        <div className="flex min-w-0 flex-1 items-baseline gap-1">
          <a
            href={job.url}
            target="_blank"
            rel="noreferrer"
            onClick={() => onOpen(job.id)}
            className={cn(
              'hover:underline truncate min-w-0 text-sm',
              OVER_ROW_LINK,
              !read && UNREAD_LINK,
            )}
            title={job.url}
          >
            {shortUrl(job.url)}
          </a>
          {aliases.length > 0 && (
            <span className={cn('shrink-0', OVER_ROW_LINK)} title={aliases.join('\n')}>
              +{aliases.length}
            </span>
          )}
        </div>
      </Cell>
      <Cell column="company" className={cn('truncate', CARD_LEAD)}>
        {job.company ?? '—'}
      </Cell>
      {/* The font on the date, not the cell: a card's label is the cell's ::before. */}
      <Cell column="posted" className="text-muted-foreground whitespace-nowrap">
        {job.posted ? <span className={DATE_FONT}>{formatPosted(job.posted)}</span> : '—'}
      </Cell>
      <Cell column="status">
        <StatusBadge job={job} />
      </Cell>
      <Cell
        column="seen"
        className={cn(
          'whitespace-nowrap',
          isNew ? 'font-medium text-foreground' : 'text-muted-foreground',
        )}
      >
        <span className={OVER_ROW_LINK} title={dayjs(job.createdAt).format('YYYY-MM-DD HH:mm:ss')}>
          {dayjs(job.createdAt).fromNow()}
        </span>
      </Cell>
    </tr>
  );
}

/** The address without its scheme, so a narrow column spends its width on host and path. */
const shortUrl = (url: string): string => url.replace(/^https?:\/\/(?:www\.)?/, '');

function Cell({ column, className, ...props }: { column: Column } & React.ComponentProps<'td'>) {
  return (
    <td
      role="cell"
      data-label={COLUMNS[column].heading}
      // min-w-0: a grid item is otherwise as wide as its content, whatever its track.
      className={cn('min-w-0 py-2', CARD_LINE, className)}
      {...props}
    />
  );
}
