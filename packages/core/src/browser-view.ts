// No imports: the dashboard bundles this file for its link to the container's browsers.

/** neko's port in the browser container, beside the API's 1356. */
export const BROWSER_VIEW_PORT = 1357;

/** usr and pwd log in on load (noauth takes any), and embed drops neko's header and bottom panel
 *  so the browser gets the tab's full height. */
export const BROWSER_VIEW_URL = `http://127.0.0.1:${BROWSER_VIEW_PORT}/?usr=postingwatch&pwd=postingwatch&embed=1`;
