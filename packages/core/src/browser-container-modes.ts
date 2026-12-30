// No imports: the dashboard bundles this file for the browser select.

export const BROWSER_CONTAINER_MODES = ['off', 'nvidia', 'amd', 'intel', 'software'] as const;
export type BrowserContainerMode = (typeof BROWSER_CONTAINER_MODES)[number];

/** An unrecognised value falls back to off: a typo must not start a container. */
export function parseBrowserContainerMode(raw: string | undefined): BrowserContainerMode {
  const mode = (raw ?? '').trim().toLowerCase();
  return BROWSER_CONTAINER_MODES.find((m) => m === mode) ?? 'off';
}
