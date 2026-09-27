// No imports: the dashboard bundles this file, and core's config would pull Node into the page.

/** What the site report can find wrong with a site, as `/api/site-health` names it. */
export const SITE_PROBLEMS = {
  noJobLinks: 'no-job-links',
  listingStale: 'listing-stale',
  authWall: 'auth-wall',
  botWall: 'bot-wall',
  pagesUnloaded: 'pages-unloaded',
  descriptionUnparsed: 'description-unparsed',
  titleMissing: 'title-missing',
} as const;

export type SiteProblem = (typeof SITE_PROBLEMS)[keyof typeof SITE_PROBLEMS];
