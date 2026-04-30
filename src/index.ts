import 'dotenv/config';
import { runOnce, startScheduler } from './scheduler.js';

const args = process.argv.slice(2);
const once = args.includes('--once');

if (once) {
  try {
    await runOnce();
    process.exit(0);
  } catch (err) {
    console.error('[jobbot] Fatal error:', err);
    process.exit(1);
  }
} else {
  startScheduler();
}
