import 'dotenv/config';
import { runOnce, startScheduler } from './scheduler.js';

const args = process.argv.slice(2);
const once = args.includes('--once');

if (once) {
  // Single check then exit — useful for testing or systemd timer usage
  runOnce()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[jobbot] Fatal error:', err);
      process.exit(1);
    });
} else {
  startScheduler();
}
