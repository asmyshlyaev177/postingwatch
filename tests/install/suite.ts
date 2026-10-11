// One distro's install test: a fresh desktop, install.sh piped from the host as the README tells a
// user to, then everything a user does next. The steps run in order on one guest.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DISTROS } from './distros.js';
import {
  getRealFetchScript,
  parseReport,
  readRealSites,
  SETTINGS,
  STOP_JOBBOT,
} from './real-fetch.js';
import { INSTALLER, publishWorkingTree, serveFiles, type FileServer } from './serve.js';
import { getSessionPrefix, waitForSession } from './session.js';
import { basePath, resetLogDir, startVm, type CommandResult, type Vm } from './vm.js';

const MINUTE = 60_000;
const ENTRY = '~/.local/share/applications/jobbot.desktop';
const WANTED_NODE = fs.readFileSync(path.join(import.meta.dirname, '../../.nvmrc'), 'utf8').trim();
// Every program the installer may run as root: the package managers, and the `install` and `rm`
// Brave's own script uses for its repository key and source list.
const ROOT_PROGRAMS = new Set(['apt-get', 'dnf', 'pacman', 'install', 'rm', 'env']);

/** Logs each sudo call to ~/sudo-calls, then runs the real sudo. */
const SUDO_SPY = `mkdir -p ~/spy && cat > ~/spy/sudo <<'EOF'
#!/bin/sh
echo "$*" >> ~/sudo-calls
exec /usr/bin/sudo "$@"
EOF
chmod +x ~/spy/sudo`;

/** What a user pastes, with whichever of curl and wget the desktop ships. */
const getInstallCommand = (url: string): string => `set -o pipefail
export PATH="$HOME/spy:$PATH" JOBBOT_REPO=${url}/jobbot.git JOBBOT_START=0
rm -f ~/sudo-calls
if command -v curl >/dev/null; then curl -fsSL ${url}/install.sh | bash
else wget -qO- ${url}/install.sh | bash; fi`;

/** A new terminal: an interactive bash reads ~/.bashrc, where nvm put itself. */
const inNewTerminal = (command: string): string =>
  `bash -ic '${command.replaceAll("'", "'\\''")}' 2>&1`;

const HEALTH = inNewTerminal(
  `node -e "fetch('http://127.0.0.1:1356/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"`,
);

const tail = ({ output }: CommandResult): string => output.split('\n').slice(-60).join('\n');

const REAL_SITES = readRealSites();

async function waitFor(vm: Vm, command: string, isWanted: boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (((await vm.run(command, { logName: 'wait' })).code === 0) === isWanted) return true;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  return false;
}

export function defineInstallSuite(name: string): void {
  const distro = DISTROS[name];
  if (!distro) throw new Error(`no distro ${name}`);
  const base = basePath(name);
  const inSession = (command: string): string => getSessionPrefix(distro.sessionProcess) + command;

  describe.skipIf(!fs.existsSync(base))(`install.sh on ${name}`, () => {
    let vm: Vm;
    let server: FileServer;
    let tree: string | undefined;

    beforeAll(async () => {
      resetLogDir(`test-${name}`);
      tree = publishWorkingTree();
      const routes = { '/install.sh': INSTALLER, '/jobbot.git': tree };
      // Only for the real fetch; the guest is a snapshot, so the copy and its keys go with it.
      server = await serveFiles(REAL_SITES ? { ...routes, '/settings.jsonc': SETTINGS } : routes);
      vm = await startVm({ name: `test-${name}`, disk: base, isSnapshot: true });
      await vm.waitForSsh(5 * MINUTE);
      await waitForSession(vm, distro, 5 * MINUTE);
      expect((await vm.run(SUDO_SPY)).code).toBe(0);
    }, 12 * MINUTE);

    afterAll(async () => {
      await vm?.screenshot('end').catch(() => undefined);
      await vm?.stop();
      await server?.close();
      if (tree) fs.rmSync(path.dirname(tree), { recursive: true, force: true });
    });

    it('starts from a desktop with no Node, pnpm, uv or Brave', async () => {
      const probe =
        'for c in node pnpm uv brave brave-browser; do command -v $c && exit 1; done; true';

      expect((await vm.run(inNewTerminal(probe))).code).toBe(0);
    });

    it(
      'installs with the one command the README gives',
      async () => {
        const run = await vm.run(getInstallCommand(server.url), {
          timeoutMs: 40 * MINUTE,
          logName: 'install-1',
        });

        expect(run.code, tail(run)).toBe(0);
        // What `pnpm start` runs; built by the install, so the first start loads it at once.
        expect((await vm.run('test -s ~/jobbot/dist/jobbot.mjs')).code, 'no bundle').toBe(0);
      },
      41 * MINUTE,
    );

    it('runs as root only the package managers and their repository setup', async () => {
      const calls = (await vm.run('cat ~/sudo-calls 2>/dev/null')).output.trim().split('\n');

      // makepkg calls `sudo -k /usr/bin/pacman …`: the program is the first word that is no option.
      const getProgram = (call: string): string =>
        path.basename(call.split(' ').find((word) => !word.startsWith('-')) ?? '');
      const programs = calls.filter(Boolean).map(getProgram);
      expect(
        programs.filter((program) => !ROOT_PROGRAMS.has(program)),
        calls.join('\n'),
      ).toEqual([]);
    });

    it('leaves Node, pnpm, uv, git and Brave in a new terminal', async () => {
      const run = await vm.run(
        inNewTerminal(
          'node -p process.versions.node && pnpm -v && uv --version && git --version && ' +
            '(command -v brave-browser || command -v brave)',
        ),
      );

      expect(run.code, run.output).toBe(0);
      // An interactive bash over SSH warns about job control before any output.
      expect(run.output).toMatch(new RegExp(`^${WANTED_NODE}\\.\\d+\\.\\d+$`, 'm'));
    });

    it('adds a JobBot entry to the app menu', async () => {
      const validate = `test -f ${ENTRY} && (! command -v desktop-file-validate || desktop-file-validate ${ENTRY})`;

      const run = await vm.run(validate);

      expect(run.code, run.output).toBe(0);
    });

    it(
      'starts jobbot from that entry, in a terminal, and stops it with Ctrl+C',
      async () => {
        await vm.run(inSession(`${distro.launchEntry} >/dev/null 2>&1 &`), { logName: 'launch' });

        const isUp = await waitFor(vm, HEALTH, true, 3 * MINUTE);
        await vm.screenshot('launched');
        expect(isUp, 'no API answered on 127.0.0.1:1356 after the launch').toBe(true);
        await vm.run(STOP_JOBBOT);
        expect(await waitFor(vm, HEALTH, false, MINUTE)).toBe(true);
        expect(await waitFor(vm, 'pgrep -f "[l]aunch-linux.sh"', false, MINUTE)).toBe(true);
      },
      6 * MINUTE,
    );

    it(
      'passes the whole e2e suite in the desktop session',
      async () => {
        const run = await vm.run(inSession(inNewTerminal('cd ~/jobbot && pnpm test:e2e')), {
          timeoutMs: 40 * MINUTE,
          logName: 'e2e',
        });

        expect(run.code, tail(run)).toBe(0);
      },
      41 * MINUTE,
    );

    it.skipIf(!REAL_SITES)(
      'fetches the live LinkedIn search and Google sweep with the developer settings',
      async () => {
        const script = getRealFetchScript(server.url, REAL_SITES ?? { google: '', linkedin: '' });

        const run = await vm.run(inSession(inNewTerminal(script)), {
          timeoutMs: 60 * MINUTE,
          logName: 'real-fetch',
        });

        expect(run.output, tail(run)).toContain('FETCH_EXIT=0');
        const report = parseReport(run.output);
        const linkedin = report.sites.find((s) => s.site.includes('linkedin'));
        expect(linkedin?.listing?.lastJobLinksAt, JSON.stringify(linkedin)).toBeTruthy();
        expect(report.jobSites.some((site) => site.includes('linkedin'))).toBe(true);
        // The search browser only has to have run and reached Google. What Google answers follows the
        // host address's recent traffic, not the distro: one evening it walled three sweeps and gave a
        // fourth empty pages (Alex, 2026-10-11). A listing row of any kind means it got that far.
        const google = report.sites.find((s) => s.site.includes('google'));
        expect(google?.listing, JSON.stringify(google)).toBeTruthy();
      },
      61 * MINUTE,
    );

    // From a terminal opened after the install, as a user would, so nvm's Node is on PATH.
    it(
      'runs again with no sudo and nothing reinstalled',
      async () => {
        const run = await vm.run(inNewTerminal(getInstallCommand(server.url)), {
          timeoutMs: 15 * MINUTE,
          logName: 'install-2',
        });

        expect(run.code, tail(run)).toBe(0);
        expect(run.output).toMatch(/Node v\d+\S* and pnpm \S+ found/);
        expect((await vm.run('test -s ~/sudo-calls')).code, 'sudo ran on the rerun').not.toBe(0);
      },
      16 * MINUTE,
    );
  });
}
