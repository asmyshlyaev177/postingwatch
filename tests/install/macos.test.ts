// install.sh on a macOS 15 desktop with no developer tools, piped from the host as the README tells a
// user to, then everything a user does next. Each step runs in a Terminal window of the desktop.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DIALOG_EXIT, inTerminal, waitForDesktop } from './macos.js';
import {
  E2E_COMMAND,
  getRealFetchScript,
  parseReport,
  readRealSites,
  SETTINGS,
} from './real-fetch.js';
import {
  INSTALLER,
  publishWorkingTree,
  serveFiles,
  type FileServer,
  type PublishedTree,
} from './serve.js';
import {
  COPIED_FROM_DOWNLOADS,
  getInstallCommand,
  getUnpackedInstallCommand,
  IS_ARCHIVE_INSTALL,
  IS_COPY_UNTOUCHED,
  IS_UPDATED_IN_PLACE,
  PLANT_REMOVED_FILE,
  readSudoCalls,
  REBUILT_BUNDLE,
  SUDO_SPY,
} from './suite.js';
import { basePath, MACOS_FIRMWARE, resetLogDir, startVm, tail, waitFor, type Vm } from './vm.js';

const MINUTE = 60_000;
const NAME = 'macos';
const WANTED_NODE = fs.readFileSync(path.join(import.meta.dirname, '../../.nvmrc'), 'utf8').trim();
const REAL_SITES = readRealSites();
const SHORTCUT = '~/Desktop/PostingWatch.command';
const HEALTH = 'curl -fsS -m 5 http://127.0.0.1:1356/api/health >/dev/null';
// The shell Terminal runs the shortcut in, found by its command line; the brackets keep pgrep from
// matching the SSH command that carries the pattern.
const FIND_LAUNCHER = "pgrep -f '[P]ostingWatch.command' | head -n 1";

/** Ctrl+C in the shortcut's window, as the terminal sends it: SIGINT to the foreground process group
 *  of its tty. */
const PRESS_CTRL_C = `pid=$(${FIND_LAUNCHER})
[ -n "$pid" ] || { echo 'no shortcut shell'; exit 1; }
ps -o tty= -p "$pid" | tr -d ' ' > ~/launcher-tty
kill -INT -"$(ps -o tpgid= -p "$pid" | tr -d ' ')"`;

describe.skipIf(!fs.existsSync(basePath(NAME)) || !fs.existsSync(MACOS_FIRMWARE))(
  'install.sh on macOS 15',
  () => {
    let vm: Vm;
    let server: FileServer;
    let tree: PublishedTree | undefined;

    beforeAll(async () => {
      resetLogDir(`test-${NAME}`);
      tree = publishWorkingTree();
      const routes = { '/install.sh': INSTALLER, ...tree.routes };
      // Only for the real fetch; the guest is a snapshot, so the copy and its keys go with it.
      server = await serveFiles(REAL_SITES ? { ...routes, '/settings.jsonc': SETTINGS } : routes);
      vm = await startVm({
        name: `test-${NAME}`,
        disk: basePath(NAME),
        isSnapshot: true,
        os: 'macos',
      });
      await vm.waitForSsh(10 * MINUTE);
      await waitForDesktop(vm, 5 * MINUTE);
      expect((await vm.run(SUDO_SPY)).code).toBe(0);
    }, 17 * MINUTE);

    afterAll(async () => {
      await vm?.screenshot('end').catch(() => undefined);
      await vm?.stop();
      await server?.close();
      if (tree) fs.rmSync(tree.dir, { recursive: true, force: true });
    });

    it('starts from a desktop with no Command Line Tools, Node, pnpm, uv or Brave', async () => {
      // /usr/bin/git is there on every Mac, as a stub that offers to install the tools.
      const probe = `xcode-select -p && exit 1
for c in node pnpm uv; do command -v $c && exit 1; done
ls -d "/Applications/Brave Browser.app" ~/Applications/"Brave Browser.app" 2>/dev/null && exit 1
true`;

      const run = await vm.run(inTerminal(probe));

      expect(run.code, run.output).toBe(0);
    });

    it(
      'installs with the one command the README gives, and no dialog',
      async () => {
        const run = await vm.run(inTerminal(getInstallCommand(server.url)), {
          timeoutMs: 50 * MINUTE,
          logName: 'install-1',
        });

        await vm.screenshot('installed');
        expect(run.code, tail(run)).not.toBe(DIALOG_EXIT);
        expect(run.code, tail(run)).toBe(0);
        // What `pnpm start` runs; built by the install, so the first start loads it at once.
        expect(
          (await vm.run('test -s ~/postingwatch/dist/postingwatch.mjs')).code,
          'no bundle',
        ).toBe(0);
      },
      51 * MINUTE,
    );

    // git is what the Command Line Tools were installed for, and the archive needs none.
    it('unpacks PostingWatch from the archive, with no Command Line Tools and nothing run as root', async () => {
      expect((await vm.run(IS_ARCHIVE_INSTALL)).code).toBe(0);
      const tools = await vm.run('xcode-select -p');
      expect(tools.code, 'the Command Line Tools are installed').not.toBe(0);
      expect(await readSudoCalls(vm)).toEqual([]);
    });

    it("leaves pnpm, PostingWatch's Node, uv and Brave in a new terminal", async () => {
      const run = await vm.run(
        inTerminal(
          'cd ~/postingwatch && pnpm exec node -p process.versions.node && pnpm -v && uv --version && ' +
            'ls -d "/Applications/Brave Browser.app"',
        ),
      );

      expect(run.code, run.output).toBe(0);
      expect(run.output).toMatch(new RegExp(`^${WANTED_NODE}\\.\\d+\\.\\d+$`, 'm'));
    });

    it('puts a PostingWatch shortcut on the desktop', async () => {
      const run = await vm.run(`test -x ${SHORTCUT} && cat ${SHORTCUT}`);

      expect(run.code, run.output).toBe(0);
      expect(run.output).toContain('pnpm start --open');
    });

    it(
      'starts PostingWatch from that shortcut, and stops it and closes its window with Ctrl+C',
      async () => {
        // `open` hands the file to Terminal through Launch Services, as a double-click in Finder does.
        expect((await vm.run(`open ${SHORTCUT}`, { logName: 'launch' })).code).toBe(0);

        const isUp = await waitFor(vm, HEALTH, true, 3 * MINUTE);
        await vm.screenshot('launched');
        expect(isUp, 'no API answered on 127.0.0.1:1356 after the launch').toBe(true);
        const stop = await vm.run(PRESS_CTRL_C, { logName: 'launch' });
        expect(stop.code, stop.output).toBe(0);
        expect(await waitFor(vm, HEALTH, false, MINUTE)).toBe(true);
        // The window closes once its shell has ended, which leaves nothing on its tty.
        const isClosed = await waitFor(
          vm,
          'ps -t "$(cat ~/launcher-tty)" -o pid= | grep -q .',
          false,
          MINUTE,
        );
        expect(isClosed, 'the shortcut window still runs a shell').toBe(true);
      },
      6 * MINUTE,
    );

    it(
      'passes the e2e suite in the desktop session, all but WebGL',
      async () => {
        // macOS has no driver for a virtual GPU, so the CPU draws every page and there is no WebGL;
        // fewer files side by side keep the waits within their limits, as on Windows.
        const run = await vm.run(
          inTerminal(
            `cd ~/postingwatch && POSTINGWATCH_E2E_NO_GPU=1 ${E2E_COMMAND} --maxWorkers 4`,
          ),
          { timeoutMs: 50 * MINUTE, logName: 'e2e' },
        );

        expect(run.code, tail(run)).toBe(0);
      },
      51 * MINUTE,
    );

    it.skipIf(!REAL_SITES)(
      'fetches the live LinkedIn search and Google sweep with the developer settings',
      async () => {
        const script = getRealFetchScript(server.url, REAL_SITES ?? { google: '', linkedin: '' });

        const run = await vm.run(inTerminal(script), {
          timeoutMs: 60 * MINUTE,
          logName: 'real-fetch',
        });

        expect(run.output, tail(run)).toContain('FETCH_EXIT=0');
        const report = parseReport(run.output);
        const linkedin = report.sites.find((s) => s.site.includes('linkedin'));
        expect(linkedin?.listing?.lastJobLinksAt, JSON.stringify(linkedin)).toBeTruthy();
        expect(report.jobSites.some((site) => site.includes('linkedin'))).toBe(true);
        // As on Linux (suite.ts): the search browser only has to have run and reached Google.
        const google = report.sites.find((s) => s.site.includes('google'));
        expect(google?.listing, JSON.stringify(google)).toBeTruthy();
      },
      61 * MINUTE,
    );

    it(
      'runs again, updating PostingWatch in place, with no sudo and nothing reinstalled',
      async () => {
        expect((await vm.run(PLANT_REMOVED_FILE)).code).toBe(0);

        const run = await vm.run(inTerminal(getInstallCommand(server.url)), {
          timeoutMs: 15 * MINUTE,
          logName: 'install-2',
        });

        expect(run.code, tail(run)).toBe(0);
        expect(run.output).toMatch(/pnpm \S+ found/);
        expect(run.output).not.toMatch(/Installing (Apple|Brave|pnpm)/);
        expect(run.output).toMatch(REBUILT_BUNDLE);
        expect((await vm.run(IS_UPDATED_IN_PLACE)).code).toBe(0);
        expect((await vm.run('test -s ~/sudo-calls')).code, 'sudo ran on the rerun').not.toBe(0);
      },
      16 * MINUTE,
    );

    it(
      'installs a newer version unpacked by hand into the same folder, keeping settings and data',
      async () => {
        expect((await vm.run(PLANT_REMOVED_FILE)).code).toBe(0);

        const run = await vm.run(inTerminal(getUnpackedInstallCommand(server.url)), {
          timeoutMs: 15 * MINUTE,
          logName: 'install-3',
        });

        expect(run.code, tail(run)).toBe(0);
        expect(run.output).toMatch(COPIED_FROM_DOWNLOADS);
        expect(run.output).toMatch(REBUILT_BUNDLE);
        expect((await vm.run(IS_UPDATED_IN_PLACE)).code).toBe(0);
        expect((await vm.run(IS_COPY_UNTOUCHED)).code).toBe(0);
        expect((await vm.run('test -s ~/sudo-calls')).code, 'sudo ran').not.toBe(0);
      },
      16 * MINUTE,
    );
  },
);
