import dayjs from 'dayjs';
import { LoaderCircle, Search } from 'lucide-react';
import {
  channelLine,
  joinChannels,
  setChannelOn,
  type ChannelRow,
} from '@postingwatch/core/telegram-channels';
import type { ChannelReport, TelegramDiscovery } from '../api';
import { useStartDiscovery, useTelegramChannels } from '../hooks/useTelegramChannels';
import { DATE_TIME } from '../lib/dates';
import { cn } from '../lib/utils';
import { Button } from './ui/button';

const STEP_LABELS: Record<'search' | 'read', string> = {
  search: 'Searching lyzem.com',
  read: 'Reading channel previews',
};

/** One line on the run: where it is, why it failed, or when the list was made. */
function discoveryLine(discovery: TelegramDiscovery, discoveredAt: number | null): string {
  if (discovery.state === 'running') {
    const { progress } = discovery;
    return progress
      ? `${STEP_LABELS[progress.step]}: ${progress.done} of ${progress.total}`
      : 'Starting…';
  }
  if (discovery.state === 'failed') return `Discovery failed: ${discovery.error}`;
  return discoveredAt
    ? `Discovered ${dayjs(discoveredAt).format(DATE_TIME)}`
    : 'Not discovered yet';
}

const COLUMNS = [
  { label: 'On', isNumber: false },
  { label: 'Channel', isNumber: false },
  { label: 'Matching / wk', isNumber: true },
  { label: 'Posts / wk', isNumber: true },
  { label: 'Subscribers', isNumber: true },
  { label: 'Last post', isNumber: true },
  { label: 'Language', isNumber: false },
];
const lastPostOf = (days: number): string => (days === 0 ? 'today' : `${days}d ago`);
const NUMBER_CELL = 'px-2 py-1.5 text-right tabular-nums';

function ChannelTableRow({
  row,
  onSwitch,
}: {
  row: ChannelRow<ChannelReport>;
  onSwitch: (isOn: boolean) => void;
}) {
  const { channel, isOn, report } = row;
  const dash = <span className="text-muted-foreground">–</span>;
  return (
    <tr className="border-t border-border">
      <td className="px-2 py-1.5">
        <input
          type="checkbox"
          role="switch"
          aria-label={`Watch ${channel}`}
          className="h-3.5 w-3.5 accent-primary"
          checked={isOn}
          onChange={(e) => onSwitch(e.target.checked)}
        />
      </td>
      <td className="max-w-[18rem] px-2 py-1.5">
        <a
          href={channelLine(channel)}
          target="_blank"
          rel="noreferrer"
          className="block truncate text-foreground hover:underline"
        >
          {report?.title || channel}
        </a>
        <span className="text-muted-foreground">@{channel}</span>
      </td>
      <td className={cn(NUMBER_CELL, report?.matchingPerWeek === 0 && 'text-muted-foreground')}>
        {report ? report.matchingPerWeek : dash}
      </td>
      <td className={NUMBER_CELL}>{report ? report.postsPerWeek : dash}</td>
      <td className={NUMBER_CELL}>{report?.subscribers?.toLocaleString() ?? dash}</td>
      <td className={NUMBER_CELL}>{report ? lastPostOf(report.lastPostDays) : dash}</td>
      <td className="px-2 py-1.5 capitalize">{report?.language ?? dash}</td>
    </tr>
  );
}

function ChannelTable({
  rows,
  onSwitch,
}: {
  rows: ChannelRow<ChannelReport>[];
  onSwitch: (channel: string, isOn: boolean) => void;
}) {
  if (rows.length === 0) {
    return (
      <p className="py-4 text-center text-xs text-muted-foreground">
        No channels yet. Discover searches for channels posting jobs for your search titles, in each
        allowed language.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-xs">
        <thead className="text-left text-muted-foreground">
          <tr>
            {COLUMNS.map(({ label, isNumber }) => (
              <th
                key={label}
                className={cn(
                  'whitespace-nowrap px-2 py-1.5 font-medium',
                  isNumber && 'text-right',
                )}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <ChannelTableRow
              key={row.channel}
              row={row}
              onSwitch={(isOn) => onSwitch(row.channel, isOn)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The Telegram channels under the job sites: a switch edits the job-sites draft, as Ctrl+/ on its
 *  line would, so Save keeps it with the rest of the form. */
export function TelegramChannels({
  jobSites,
  onJobSitesChange,
}: {
  jobSites: string;
  onJobSitesChange: (next: string) => void;
}) {
  const { data: view, error } = useTelegramChannels();
  const discover = useStartDiscovery();
  const isRunning = view?.discovery.state === 'running';
  const line = view ? discoveryLine(view.discovery, view.discoveredAt) : error?.message;
  const rows = joinChannels(jobSites, view?.channels ?? []);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-xs font-medium text-foreground">Telegram channels</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="gap-1.5"
          disabled={!view || isRunning || discover.isPending}
          onClick={() => discover.mutate()}
          title="Searches lyzem.com and reads each channel's public preview; takes a few minutes"
        >
          {isRunning ? (
            <LoaderCircle className="h-3.5 w-3.5 motion-safe:animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
          Discover
        </Button>
        <span
          className={cn(
            'text-xs text-muted-foreground',
            view?.discovery.state === 'failed' && 'text-destructive',
          )}
        >
          {discover.error?.message ?? line}
        </span>
      </div>
      <ChannelTable
        rows={rows}
        onSwitch={(channel, isOn) => onJobSitesChange(setChannelOn(jobSites, channel, isOn))}
      />
      <span className="block text-[11px] leading-snug text-muted-foreground">
        A switch adds, comments out or uncomments the channel&apos;s line in the job sites above;
        Save keeps it. Matching / wk counts posts holding your keywords and a job posting&apos;s
        words.
      </span>
    </div>
  );
}
