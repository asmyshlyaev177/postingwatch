// Put a backup in place: `pnpm restore data/backups/jobbot-<stamp>.db.gz`.
// Refuses while the API answers, since the file it holds open would not be
// the one restored. What was there is kept beside it. See "Restore" in README.md.
import fs from 'node:fs';
import path from 'node:path';
import { listArchives, restoreDb } from '@jobbot/core/backup';
import { config } from '@jobbot/core/config';
import { dbPath } from '@jobbot/core/db';

async function apiAnswers(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

const archive = process.argv[2];
if (!archive || !fs.existsSync(archive)) {
  console.error('usage: pnpm restore <data/backups/jobbot-<stamp>.db.gz>');
  console.error('available:');
  for (const file of listArchives(path.join(config.dataDir, 'backups'))) console.error(`  ${file}`);
  process.exit(1);
}
if (await apiAnswers(config.api.url)) {
  console.error(
    `the API at ${config.api.url} is running and holds ${dbPath()} open — stop it first`,
  );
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
