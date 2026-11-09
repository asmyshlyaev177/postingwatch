import { Search } from 'lucide-react';
import type { JobCounts } from '../api';
import { useDashboardState, type Filter } from '../hooks/useDashboardState';
import { countOf, FILTERS } from '../list';
import { CheckNewButton } from './CheckNewButton';
import { RangeSelect } from './RangeSelect';
import { Button } from './ui/button';
import { Input } from './ui/input';

interface ListControlsProps {
  /** Absent until the tab labels load; the buttons read as bare names until then. */
  counts?: JobCounts;
  maxAgeDays: number | null;
}

/** What the list shows: the status tabs, how far back it goes, and the search, each a URL
 *  parameter; and Check New over the Sent tab. */
export function ListControls({ counts, maxAgeDays }: ListControlsProps) {
  // Not passed down: state-in-url keys its store on the default-state object, so
  // every component calling this hook reads and writes the same one.
  const { state, updateUrl } = useDashboardState();
  const { filter, search, range } = state;
  const isSearching = search.trim() !== '';
  const tab = (f: Filter) => (
    <Button
      key={f}
      size="sm"
      variant={filter === f ? 'default' : 'outline'}
      className="capitalize"
      onClick={() => updateUrl({ filter: f })}
    >
      {counts ? `${f} (${countOf(counts, f)})` : f}
    </Button>
  );
  const sentAt = FILTERS.indexOf('sent');

  return (
    <div className="shrink-0 px-6 py-3 border-b border-border flex items-end gap-3 flex-wrap">
      {/* Check New stands over the Sent tab whose unread rows it opens: the second column starts at
          that tab. Its contained width keeps a long status from widening the column under the tabs. */}
      <div className="grid grid-cols-[auto_auto] gap-x-1.5">
        <CheckNewButton className="col-start-2 mb-1.5 [contain:inline-size]" />
        <div className="row-start-2 flex flex-wrap gap-1.5">
          {FILTERS.slice(0, sentAt).map(tab)}
        </div>
        <div className="row-start-2 flex flex-wrap gap-1.5">{FILTERS.slice(sentAt).map(tab)}</div>
      </div>
      <RangeSelect
        value={range}
        onChange={(range) => updateUrl({ range })}
        maxAgeDays={maxAgeDays}
        label={isSearching ? 'A search covers all time' : 'How far back the list goes'}
        disabled={isSearching}
        className="ml-auto"
      />
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
        <Input
          type="search"
          placeholder="Search title, company, URL…"
          value={search}
          onChange={(e) => updateUrl({ search: e.target.value })}
          className="pl-8 w-64"
        />
      </div>
    </div>
  );
}
