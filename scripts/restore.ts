// Put a backup in place: `pnpm restore data/backups/postingwatch-<stamp>.db.gz`.
// Refuses while an API holds the store, since the file it holds open would not
// be the one restored. What was there is kept beside it. See "Backups" in docs/running.md.
import fs from 'node:fs';
import path from 'node:path';
import { listArchives, restoreDb } from '@postingwatch/core/backup';
import { config } from '@postingwatch/core/config';
import { dbPath } from '@postingwatch/core/db';
import { claimStore } from '@postingwatch/core/store-lock';

const archive = process.argv[2];
if (!archive || !fs.existsSync(archive)) {
  console.error('usage: pnpm restore <data/backups/postingwatch-<stamp>.db.gz>');
  console.error('available:');
  for (const file of listArchives(path.join(config.dataDir, 'backups'))) console.error(`  ${file}`);
  process.exit(1);
}
// The lock every API holds while it runs, wherever it listens. Holding it also keeps a new API
// from opening the store mid-restore.
const claim = claimStore(config.dataDir);
if (!claim.ok) {
  const holder = claim.holderPid ? ` (pid ${claim.holderPid})` : '';
  console.error(`an API${holder} holds ${dbPath()} open — stop it first`);
  process.exit(1);
}

try {
  const { replaced, inspection } = await restoreDb({ archive, target: dbPath() });
  console.log(
    `restored ${archive} -> ${dbPath()} (${inspection.jobs} jobs / ${inspection.urls} urls); ` +
      `the previous file is kept as ${replaced}`,
  );
} catch (err) {
  console.error(`restore failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
