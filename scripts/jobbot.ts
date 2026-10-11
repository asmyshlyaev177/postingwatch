// `jobbot <command>`: the bundle's entry (`pnpm build`), and under tsx what `pnpm start` and the
// children the API starts run, so source and bundle go through one table.
import { JOBBOT_COMMANDS, type JobbotCommand } from '@jobbot/core/child-process';

// Imported on demand: the API listens and the fetcher runs as their modules load.
const COMMANDS: Record<JobbotCommand, () => Promise<unknown>> = {
  start: async () => (await import('./start.js')).main(),
  api: () => import('@jobbot/api/index'),
  fetcher: () => import('@jobbot/fetcher/index'),
  browser: () => import('./start-browser.js'),
  shortcut: async () => (await import('./desktop-shortcut.js')).main(),
};

const isCommand = (value: string | undefined): value is JobbotCommand =>
  (JOBBOT_COMMANDS as readonly (string | undefined)[]).includes(value);

const command = process.argv[2];
if (!isCommand(command)) {
  console.error(`usage: jobbot <${JOBBOT_COMMANDS.join('|')}> [args…]`);
  process.exit(2);
}
// Each command reads its own arguments from argv[2] on, as when it ran as a script of its own.
process.argv.splice(2, 1);
await COMMANDS[command]();
