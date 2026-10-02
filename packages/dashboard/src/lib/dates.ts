/** How the dashboard writes a moment: sortable, to the minute, in local time. */
export const DATE_TIME = 'YYYY-MM-DD HH:mm';

/** Dates in a monospace face, so their digits line up down a column. */
export const DATE_FONT = 'font-mono';

// A clock time ending a board's value, then the fraction and zone it does not need.
const TIME_TAIL =
  /(\d{1,2}:\d{2}(?::\d{2})?)(?:\.\d+)?( ?[AaPp][Mm])?\s*(?:Z|UTC|GMT(?:[+-]\d{1,2}(?::?\d{2})?)?|[+-]\d{2}(?::?\d{2})?)?$/;

// ISO's T between the date and the time.
const ISO_T = /^(\d{4}-\d{2}-\d{2})T(?=\d)/;

// Java's Date.toString(), "Thu Oct 01 02:01:00 UTC 2026": the year sits after the zone.
const JAVA_DATE = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d{2}) (\d{2}:\d{2}:\d{2}) \S+ (\d{4})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A board's posted value as the date and time it wrote, less the weekday, fraction and zone. */
export const formatPosted = (posted: string): string => {
  const java = JAVA_DATE.exec(posted);
  if (!java) return posted.replace(TIME_TAIL, '$1$2').replace(ISO_T, '$1 ');
  const [, month, day, time, year] = java;
  const monthNumber = MONTHS.indexOf(month) + 1;
  if (monthNumber === 0) return posted;
  return `${year}-${String(monthNumber).padStart(2, '0')}-${day} ${time}`;
};
