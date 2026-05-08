import cron from 'node-cron';
import { config } from './config.js';
import { loadSiteConfigs } from './sites.js';
import { runAllSites } from './scraper.js';
import { sendNotification, buildText } from './notifier.js';
import { debugLog } from './debug.js';

export async function runOnce(): Promise<void> {
  const started = Date.now();
  console.log(`\n[scheduler] Run started at ${new Date().toLocaleString()}`);

  const sites = loadSiteConfigs();
  if (sites.length === 0) {
    console.log('[scheduler] No site configs found. Add .md files to the sites/ directory.');
    return;
  }

  const results = await runAllSites(sites);
  await sendNotification(results);

  const hasNew = results.some((r) => r.newEntries.length > 0 || r.authRequired);
  debugLog(hasNew ? buildText(results) : 'No new jobs found.');

  const errors = results.filter((r) => r.error);
  if (errors.length > 0) {
    console.warn('[scheduler] Sites with errors:');
    errors.forEach((r) => console.warn(`  ${r.site.name}: ${r.error}`));
  }

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`[scheduler] Done in ${elapsed}s\n`);
}

export function startScheduler(): void {
  console.log(`[scheduler] Starting with schedule: "${config.cronSchedule}"`);
  console.log('[scheduler] Running first check immediately…\n');

  let running = false;

  const runSafe = () => {
    if (running) {
      console.log('[scheduler] Run already in progress, skipping');
      return;
    }
    running = true;
    runOnce()
      .catch((err) => console.error('[scheduler] Run failed:', err))
      .finally(() => {
        running = false;
      });
  };

  runSafe();
  cron.schedule(config.cronSchedule, runSafe);
}
