// `pnpm build`'s last step, and `pnpm start`'s (scripts/run.mjs) when stale: scripts/postingwatch.ts and all
// it imports as one ESM file plain Node runs, `node dist/postingwatch.mjs <command>`, reading the repo around
// it: settings, data/, the dashboard build, the sidecar.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { repoRoot } from '@postingwatch/core/paths';
import { BUNDLE, getInputsFile } from './bundle-freshness.js';
import { isMainModule } from './is-main-module.js';

// Each loads files from beside its own module: a native addon, the notifiers' binaries.
const EXTERNAL = ['better-sqlite3', 'node-notifier'];

// Its `main` is UMD, whose require('./impl/format') esbuild cannot follow. Not every package's
// `module` first: emscripten-wasm-loader's ESM build calls namespace imports.
const JSONC_PARSER_ESM = createRequire(path.join(repoRoot, 'packages', 'core', 'package.json'))
  .resolve('jsonc-parser')
  .replace(/umd([/\\]main\.js)$/, 'esm$1');

// The CommonJS packages inside still call require() and read __dirname, which ESM lacks.
const BANNER = [
  "import { createRequire as __createRequire } from 'node:module';",
  "import { dirname as __pathDirname } from 'node:path';",
  "import { fileURLToPath as __fileURLToPath } from 'node:url';",
  'const require = __createRequire(import.meta.url);',
  'const __filename = __fileURLToPath(import.meta.url);',
  'const __dirname = __pathDirname(__filename);',
].join('\n');

// Not read through the bundle's imports, yet a change to either is a change to the bundle.
const EXTRA_INPUTS = ['pnpm-lock.yaml', path.join('scripts', 'build.ts')];

export async function buildBundle(outfile = path.join(repoRoot, BUNDLE)): Promise<void> {
  const result = await build({
    entryPoints: [path.join(repoRoot, 'scripts', 'postingwatch.ts')],
    outfile,
    // Input paths in the metafile come out relative to this.
    absWorkingDir: repoRoot,
    metafile: true,
    write: false,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: EXTERNAL,
    alias: { 'jsonc-parser': JSONC_PARSER_ESM },
    banner: { js: BANNER },
    // Neither minify nor keepNames: functions sent into a page as source must not call helpers
    // the page lacks, such as keepNames' __name (page-extractor.ts).
    logLevel: 'warning',
  });
  const sources = Object.keys(result.metafile.inputs).filter(
    (file) => !file.includes('node_modules'),
  );
  const bundle = result.outputFiles.find((file) => file.path === outfile);
  if (!bundle) throw new Error(`esbuild wrote no ${outfile}`);
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  // The list first: a build cut short between the two leaves the old bundle, older than the list's
  // sources, so it reads as stale.
  fs.writeFileSync(getInputsFile(outfile), JSON.stringify([...sources, ...EXTRA_INPUTS], null, 2));
  // Whole, then renamed into place, so a `pnpm start` loading it meanwhile never reads half of it.
  const partial = `${outfile}.${process.pid}.partial`;
  fs.writeFileSync(partial, bundle.contents);
  fs.renameSync(partial, outfile);
}

if (isMainModule(import.meta.url)) await buildBundle();
