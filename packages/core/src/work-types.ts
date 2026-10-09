// No imports: settings-schema and the dashboard's forms share the one list.

/** The arrangements a posting can state and a search can accept. */
export const WORK_TYPES = ['remote', 'hybrid', 'on-site'] as const;
export type WorkType = (typeof WORK_TYPES)[number];
