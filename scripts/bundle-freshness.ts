// Plain enough for Node to run without tsx: scripts/run.mjs reads it before any bundle exists.
import fs from 'node:fs';
import path from 'node:path';

/** The bundle `pnpm start` runs, from the repo root. */
export const BUNDLE = path.join('dist', 'postingwatch.mjs');

/** Beside a bundle: the repo-relative files it was built from. */
export const getInputsFile = (bundle: string): string => bundle.replace(/\.mjs$/, '.inputs.json');

const SKIPPED_DIRS = new Set(['node_modules', 'dist']);

function getNewestChange(input: string): number {
  const stat = fs.statSync(input, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return stat?.mtimeMs ?? 0;
  let newest = 0;
  for (const entry of fs.readdirSync(input, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    newest = Math.max(newest, getNewestChange(path.join(input, entry.name)));
  }
  return newest;
}

/** A build is stale when missing, or older than any file it is built from. */
export function isStale(output: string, inputs: string[]): boolean {
  const built = fs.statSync(output, { throwIfNoEntry: false })?.mtimeMs;
  return built === undefined || inputs.some((input) => getNewestChange(input) > built);
}

function readInputs(file: string): string[] | null {
  try {
    const inputs: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(inputs) ? inputs.map(String) : null;
  } catch {
    return null;
  }
}

/** Stale too when its inputs list is missing or unreadable, since nothing then says it is current. */
export function isBundleStale(root: string, bundle = path.join(root, BUNDLE)): boolean {
  const inputs = readInputs(getInputsFile(bundle));
  return (
    !inputs ||
    isStale(
      bundle,
      inputs.map((input) => path.join(root, input)),
    )
  );
}
