// A verified snapshot of data/postingwatch.db into data/backups: `pnpm backup [--keep N]`.
// The API may keep running; the copy is one WAL read snapshot. The API also
// takes one a day by itself. See "Backups" in docs/running.md.
import path from 'node:path';
import { backupDb, DEFAULT_KEEP } from '@postingwatch/core/backup';
import { config } from '@postingwatch/core/config';
import { dbPath } from '@postingwatch/core/db';

function parseKeep(argv: string[]): number {
  const at = argv.indexOf('--keep');
  if (at === -1) return DEFAULT_KEEP;
  const keep = Number(argv[at + 1]);
  if (!Number.isInteger(keep) || keep < 1) {
    console.error(`--keep needs a positive integer, got '${argv[at + 1] ?? ''}'`);
    process.exit(2);
  }
  return keep;
}

try {
  const result = await backupDb({
    source: dbPath(),
    dir: path.join(config.dataDir, 'backups'),
    keep: parseKeep(process.argv.slice(2)),
  });
  const { jobs, urls } = result.inspection;
  console.log(`backup ok: ${result.archive} (${jobs} jobs / ${urls} urls), ${result.kept} kept`);
} catch (err) {
  console.error(`backup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
