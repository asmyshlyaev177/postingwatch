// `pnpm start`: PostingWatch from dist/postingwatch.mjs, rebuilt first when a file it was built from has changed,
// so an edit or a `git pull` never runs old code. Plain JS, so tsx loads only for a rebuild.
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { BUNDLE, isBundleStale } from './bundle-freshness.ts';

const root = path.resolve(import.meta.dirname, '..');
const bundle = path.join(root, BUNDLE);

// In this Node with no pnpm in front: on Windows pnpm can be a .cmd, which spawn() runs only
// through a shell.
function rebuild() {
  console.log(`[start] building ${BUNDLE}`);
  const build = spawnSync(process.execPath, ['--import', 'tsx', path.join('scripts', 'build.ts')], {
    cwd: root,
    stdio: 'inherit',
  });
  return build.status === 0;
}

if (isBundleStale(root) && !rebuild()) {
  if (!fs.existsSync(bundle)) {
    console.error(`[start] ${BUNDLE} did not build, and there is no earlier build to run`);
    process.exit(1);
  }
  console.log(`[start] WARNING: ${BUNDLE} did not build; the last build runs`);
}

// The bundle reads its command from argv[2], which this script was given.
await import(pathToFileURL(bundle).href);
