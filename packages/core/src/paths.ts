import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Apart from config.ts, which reads .env on import: `pnpm start` creates .env from these first.

/** The repository root: .env, settings.jsonc and data/ live here, not in a package. */
export const repoRoot = path.resolve(fileURLToPath(import.meta.url), '../../../..');

/** A path from the environment. Relative ones are read from the repo root, because `pnpm start`
 *  runs from there and `pnpm api` from packages/api. */
export function resolveFromRoot(value: string): string {
  return path.resolve(repoRoot, value);
}

/** Overridable so a test or a scratch run edits a throwaway file rather than
 *  the real one, which holds the live secrets. */
export const envFile = process.env.ENV_FILE
  ? resolveFromRoot(process.env.ENV_FILE)
  : path.join(repoRoot, '.env');

/** The settings the dashboard writes. .env still holds everything else. */
export const settingsFile = process.env.SETTINGS_FILE
  ? resolveFromRoot(process.env.SETTINGS_FILE)
  : path.join(repoRoot, 'settings.jsonc');
