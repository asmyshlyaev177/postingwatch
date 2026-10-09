/**
 * The browser as one surface for scripts and tests: the endpoint, the tabs,
 * the list page and the detail pool each live in their own module.
 */

export {
  clearCdpEndpointCache,
  closeAllTabs,
  isBrowserReachable,
  resolveCdpEndpoint,
  resolveSearchCdpEndpoint,
  waitForBrowserClose,
} from './cdp-endpoint.js';
export { extractPageContent, rotateSearchProfile, type PageContent } from './list-page.js';
export {
  forEachPageParallel,
  type DetailCallback,
  type DetailMeta,
  type DetailPoolOptions,
} from './detail-pool.js';
export { newBackgroundTab, openTab, resetTabsAt, type Tab } from './tab.js';
export {
  BROWSER_WINDOW_CLASS,
  SEARCH_WINDOW_CLASS,
  getDefaultPlacement,
  getStartupArg,
  getWindowArgs,
  getWindowFile,
  pickPlacement,
  pointInMonitor,
  readSavedWindow,
  readSavedWindowCenter,
  resolveSearchWindowPlan,
  resolveWindowPlan,
} from './window-placement.js';
