// `postingwatch <command>`: the bundle's entry (`pnpm build`), and under tsx what `pnpm start` and the
// children the API starts run, so source and bundle go through one table.
import { POSTINGWATCH_COMMANDS, type PostingWatchCommand } from '@postingwatch/core/child-process';

// Imported on demand: the API listens and the fetcher runs as their modules load.
const COMMANDS: Record<PostingWatchCommand, () => Promise<unknown>> = {
  start: async () => (await import('./start.js')).main(),
  api: () => import('@postingwatch/api/index'),
  fetcher: () => import('@postingwatch/fetcher/index'),
  browser: () => import('./start-browser.js'),
  shortcut: async () => (await import('./desktop-shortcut.js')).main(),
  // The API runs it as a child at start, so its server stays free while the store is rewritten.
  upkeep: async () => (await import('@postingwatch/api/startup')).upkeepStore(),
};

const isCommand = (value: string | undefined): value is PostingWatchCommand =>
  (POSTINGWATCH_COMMANDS as readonly (string | undefined)[]).includes(value);

const command = process.argv[2];
if (!isCommand(command)) {
  console.error(`usage: postingwatch <${POSTINGWATCH_COMMANDS.join('|')}> [args…]`);
  process.exit(2);
}
// Each command reads its own arguments from argv[2] on, as when it ran as a script of its own.
process.argv.splice(2, 1);
await COMMANDS[command]();
