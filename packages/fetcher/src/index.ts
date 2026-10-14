import { runOnce } from './run.js';
import { shutdownSidecar } from './sidecar.js';
import { log } from '@postingwatch/core/debug';

// The sidecar owns the browsers, so it is torn down explicitly rather than left
// to notice this process is gone.
try {
  await runOnce();
  await shutdownSidecar();
  log('[fetch] done — exiting');
  process.exit(0);
} catch (err) {
  log(`[fetch] Fatal error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  await shutdownSidecar();
  process.exit(1);
}
