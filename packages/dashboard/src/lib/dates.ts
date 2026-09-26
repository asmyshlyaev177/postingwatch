/** How the dashboard writes a moment: sortable, to the minute, in local time. */
export const DATE_TIME = 'YYYY-MM-DD HH:mm';

/** Dates in a monospace face, so their digits line up down a column. */
export const DATE_FONT = 'font-mono';

// An ISO timestamp: the date and time a board wrote, then the fraction and zone it does not need.
const ISO_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** A board's posted value with the date and time it wrote, less the milliseconds and zone. */
export const formatPosted = (posted: string): string => posted.replace(ISO_TIMESTAMP, '$1 $2');
