import type { InfiniteData } from '@tanstack/react-query';
import type { JobsPage } from '@postingwatch/api/contract';
import type { GhostAssessment, Job, JobCounts, JobEvent, JobStatus } from './api';
import type { Filter } from './hooks/useDashboardState';

export type JobPages = InfiniteData<JobsPage, number | undefined>;

/** A stream event about a row, which is every one but the model's. */
export type JobChange = Exclude<JobEvent, { type: 'model' }>;

/** What a tab asks the API for: its statuses, none meaning every one, and whether only likely ghosts. */
export interface FilterSpec {
  status: JobStatus[];
  ghost?: true;
}

export const FILTER_SPEC: Record<Filter, FilterSpec> = {
  all: { status: [] },
  sent: { status: ['passed'] },
  geo: { status: ['geo'] },
  dropped: { status: ['dropped', 'failed'] },
  pending: { status: ['pending', 'processing'] },
  // Not a status: a likely ghost shows in its own status tab as well.
  ghost: { status: [], ghost: true },
};
export const FILTERS = Object.keys(FILTER_SPEC) as Filter[];

export const isLikelyGhost = (job: Job): job is Job & { ghost: GhostAssessment } =>
  job.ghost?.verdict === 'ghost';

export function matchesFilter(job: Job, filter: Filter): boolean {
  const { status, ghost } = FILTER_SPEC[filter];
  if (ghost && !isLikelyGhost(job)) return false;
  return status.length === 0 || status.includes(job.status);
}

/** The ghost count is its own number: those jobs are counted under their statuses already. */
export function countOf(counts: JobCounts, filter: Filter): number {
  const { ghost, ...byStatus } = counts;
  const spec = FILTER_SPEC[filter];
  if (spec.ghost) return ghost;
  const statuses = spec.status.length > 0 ? spec.status : (Object.keys(byStatus) as JobStatus[]);
  return statuses.reduce((sum, status) => sum + byStatus[status], 0);
}

/** A row is new while it is younger than the highlight window. */
export const isFresh = (job: Job, minutes: number, now: number): boolean =>
  now - job.createdAt < minutes * 60_000;

/** The oldest row loaded. Every page after it is fetched relative to this id,
 *  never to a row count, so a row arriving at the head shifts nothing. */
const oldestLoadedId = (pages: JobsPage[]): number | undefined => pages.at(-1)?.items.at(-1)?.id;

/** A job older than the oldest row belongs to a page not read yet, which will carry it. */
function isWithinLoaded(pages: JobsPage[], id: number): boolean {
  const oldest = oldestLoadedId(pages);
  return pages.at(-1)?.next === null || oldest === undefined || id > oldest;
}

const mapPages = (data: JobPages, items: (page: JobsPage) => Job[]): JobPages => ({
  ...data,
  pages: data.pages.map((page) => ({ ...page, items: items(page) })),
});

export const eventJobId = (event: JobChange): number =>
  event.type === 'remove' ? event.id : event.job.id;

/**
 * Patch the pages with a pushed event. A row is added only where paging could
 * not fetch it again, and never while a search narrows what belongs in it.
 */
export function applyEvent(
  data: JobPages,
  event: JobChange,
  filter: Filter,
  searching: boolean,
): JobPages {
  const id = eventJobId(event);
  const present = data.pages.some((page) => page.items.some((j) => j.id === id));

  if (event.type === 'remove') {
    return present ? mapPages(data, (page) => page.items.filter((j) => j.id !== id)) : data;
  }
  const { job } = event;
  if (!matchesFilter(job, filter)) {
    return present ? mapPages(data, (page) => page.items.filter((j) => j.id !== id)) : data;
  }
  if (present) {
    return mapPages(data, (page) => page.items.map((j) => (j.id === id ? job : j)));
  }
  const [first, ...rest] = data.pages;
  // Nothing loaded yet: the first fetch carries the job, so there is no page to patch.
  if (!first || searching || !isWithinLoaded(data.pages, job.id)) return data;

  // Into the first page: a row this new sorts above everything already loaded,
  // and the cursors every later page was fetched with stay as they were.
  const head: JobsPage = { ...first, items: [...first.items, job].sort((a, b) => b.id - a.id) };
  return { ...data, pages: [head, ...rest] };
}
