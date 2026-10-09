import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Import-free: vite.config.ts and `pnpm start` read these without loading config.

/** The repository root: settings.jsonc and data/ live here, not in a package. */
export const repoRoot = path.resolve(fileURLToPath(import.meta.url), '../../../..');

/** A path from the environment. Relative ones are read from the repo root, because `pnpm start`
 *  runs from there and `pnpm api` from packages/api. */
export function resolveFromRoot(value: string): string {
  return path.resolve(repoRoot, value);
}

/** The one settings file. Overridable so a test or a scratch run edits a throwaway file
 *  rather than the real one, which holds the live secrets. */
export const settingsFile = process.env.SETTINGS_FILE
  ? resolveFromRoot(process.env.SETTINGS_FILE)
  : path.join(repoRoot, 'settings.jsonc');
