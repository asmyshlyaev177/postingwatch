import * as chrono from 'chrono-node';

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** Human-relative "posted" label ("today", "3 days ago", …) from a free-text date. */
export function formatPosted(posted: unknown): string {
  if (!posted || typeof posted !== 'string') return '';
  const parsed = chrono.parseDate(posted);
  if (!parsed) return posted;
  const diffDays = Math.round((parsed.getTime() - Date.now()) / 86_400_000);
  if (Math.abs(diffDays) < 1) return rtf.format(0, 'day'); // "today"
  if (Math.abs(diffDays) < 7) return rtf.format(diffDays, 'day');
  if (Math.abs(diffDays) < 30) return rtf.format(Math.round(diffDays / 7), 'week');
  return rtf.format(Math.round(diffDays / 30), 'month');
}

/** When a free-text posting date says the job went up, read against `now`; null when it does not parse. */
export function postedAt(posted: unknown, now = Date.now()): number | null {
  if (!posted || typeof posted !== 'string') return null;
  return chrono.parseDate(posted, new Date(now))?.getTime() ?? null;
}

/** Whole days from a free-text posting date to `now`, or null when it does not parse. */
export function daysSincePosted(posted: unknown, now = Date.now()): number | null {
  const at = postedAt(posted, now);
  return at === null ? null : Math.floor((now - at) / 86_400_000);
}
