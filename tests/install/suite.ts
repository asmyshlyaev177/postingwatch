// One distro's install test: a fresh desktop, install.sh piped from the host as the README tells a
// user to, then everything a user does next. The steps run in order on one guest.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DISTROS } from './distros.js';
import {
  E2E_COMMAND,
  getRealFetchScript,
  parseReport,
  readRealSites,
  SETTINGS,
  STOP_POSTINGWATCH,
} from './real-fetch.js';
import {
  INSTALLER,
  publishWorkingTree,
  serveFiles,
  type FileServer,
  type PublishedTree,
} from './serve.js';
import { getSessionPrefix, waitForSession } from './session.js';
import { basePath, resetLogDir, startVm, tail, waitFor, type Vm } from './vm.js';

const MINUTE = 60_000;
const ENTRY = '~/.local/share/applications/postingwatch.desktop';
const WANTED_NODE = fs.readFileSync(path.join(import.meta.dirname, '../../.nvmrc'), 'utf8').trim();
// Every program the installer may run as root: the package managers, and the `install` and `rm`
// Brave's own script uses for its repository key and source list.
const ROOT_PROGRAMS = new Set(['apt-get', 'dnf', 'pacman', 'install', 'rm', 'env']);

/** Logs each sudo call to ~/sudo-calls, then runs the real sudo. */
export const SUDO_SPY = `mkdir -p ~/spy && cat > ~/spy/sudo <<'EOF'
#!/bin/sh
echo "$*" >> ~/sudo-calls
exec /usr/bin/sudo "$@"
EOF
chmod +x ~/spy/sudo`;

/** What a user pastes, with whichever of curl and wget the desktop ships. */
export const getInstallCommand = (url: string): string => `set -o pipefail
export PATH="$HOME/spy:$PATH" POSTINGWATCH_ARCHIVE=${url}/postingwatch.tar.gz POSTINGWATCH_START=0
rm -f ~/sudo-calls
if command -v curl >/dev/null; then curl -fsSL ${url}/install.sh | bash
else wget -qO- ${url}/install.sh | bash; fi`;

// A desktop that just booted runs unattended-upgrades, which held dpkg's lock through Brave's apt-get
// install (Ubuntu, 2026-11-22). apt locks with fcntl, so flock(1) would not block it; lockf does.
const HOLD_DPKG_LOCK = `command -v apt-get >/dev/null || exit 0
sudo -n setsid nohup python3 -c 'import fcntl, time; f = open("/var/lib/dpkg/lock-frontend", "w"); fcntl.lockf(f, fcntl.LOCK_EX); time.sleep(60)' </dev/null >/dev/null 2>&1 &
sleep 2`;

// A VM's virtio GPU is none the browser container knows, so the guest's kernel is made to name Intel's
// vendor id: the install then takes the default path of a machine with an Intel GPU. The device node and
// its driver stay virtio's, which Mesa in the container drives through virgl.
const VENDOR_FILES = '$(readlink -f /sys/class/drm/renderD*/device/vendor)';
const FAKE_INTEL_GPU = `echo 0x8086 > ~/vendor && for f in ${VENDOR_FILES}; do sudo -n mount --bind ~/vendor "$f" || exit 1; done
grep -q 0x8086 /sys/class/drm/renderD*/device/vendor`;
const REAL_GPU = `for f in ${VENDOR_FILES}; do sudo -n umount "$f" || exit 1; done`;

/** A new terminal: an interactive bash reads ~/.bashrc, where pnpm's installer put itself. */
const inNewTerminal = (command: string): string =>
  `bash -ic '${command.replaceAll("'", "'\\''")}' 2>&1`;

// The Node pnpm downloaded for PostingWatch, the only one on the desktop.
const getProbe = (url: string): string =>
  inNewTerminal(
    `cd ~/postingwatch && pnpm exec node -e "fetch('${url}').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"`,
  );
const HEALTH = getProbe('http://127.0.0.1:1356/api/health');
// neko, inside the container, shows the browsers here.
const BROWSER_VIEW = getProbe('http://127.0.0.1:1357/health');
const HAS_BRAVE = 'command -v brave-browser || command -v brave';

const REAL_SITES = readRealSites();

// makepkg calls `sudo -k /usr/bin/pacman …`: the program is the first word that is no option.
export const getSudoProgram = (call: string): string =>
  path.basename(call.split(' ').find((word) => !word.startsWith('-')) ?? '');

// Arch builds Brave's AUR package, which takes git along with base-devel; that git is Brave's.
const isGitInstall = (call: string): boolean =>
  /\bgit\b/.test(call) && !call.includes('base-devel');

export const readSudoCalls = async (vm: Vm): Promise<string[]> =>
  (await vm.run('cat ~/sudo-calls 2>/dev/null')).output.trim().split('\n').filter(Boolean);

/** An archive install lists the files it unpacked; a clone would have .git instead. */
export const IS_ARCHIVE_INSTALL =
  'test ! -e ~/postingwatch/.git && test -s ~/postingwatch/.postingwatch-files';

/** Before a rerun: a file the last archive brought and the next one lacks, as when a package is
 *  removed upstream. */
export const PLANT_REMOVED_FILE = `cd ~/postingwatch && mkdir -p packages/removed &&
touch packages/removed/index.ts && echo packages/removed/index.ts >> .postingwatch-files`;

/** After that rerun: the dropped file is gone, and the settings and store PostingWatch wrote stay. */
export const IS_UPDATED_IN_PLACE =
  'cd ~/postingwatch && test ! -e packages/removed/index.ts && test -s settings.jsonc && test -d data';

// Unpacked files are newer than the last build, so `pnpm start --prepare` rebuilds from them.
export const REBUILT_BUNDLE = /building dist.postingwatch\.mjs/;

/** A newer version downloaded by hand: unpacked into ~/Downloads and installed with its own script. */
export const getUnpackedInstallCommand = (url: string): string => `set -o pipefail
export PATH="$HOME/spy:$PATH" POSTINGWATCH_START=0
rm -f ~/sudo-calls
rm -rf ~/Downloads/jobbot-test && mkdir -p ~/Downloads
if command -v curl >/dev/null; then curl -fsSL ${url}/postingwatch.tar.gz
else wget -qO- ${url}/postingwatch.tar.gz; fi | tar -xz -C ~/Downloads
cd ~/Downloads/jobbot-test && ./install.sh`;

const getSettingCheck = (mode: string): string =>
  `grep -q '"BROWSER_CONTAINER": "${mode}"' ~/postingwatch/settings.jsonc`;
const getSettingEdit = (mode: string): string =>
  `sed -i 's/"BROWSER_CONTAINER": "[a-z]*"/"BROWSER_CONTAINER": "${mode}"/' ~/postingwatch/settings.jsonc && ${getSettingCheck(mode)}`;

export const COPIED_FROM_DOWNLOADS =
  /Copying PostingWatch from \S+\/Downloads\/jobbot-test into \S+\/postingwatch/;

/** The installer of a copy unpacked by hand installed nothing into that copy. */
export const IS_COPY_UNTOUCHED =
  'test ! -e ~/Downloads/jobbot-test/node_modules && test ! -e ~/Downloads/jobbot-test/.postingwatch-files';

export function defineInstallSuite(name: string): void {
  const distro = DISTROS[name];
  if (!distro) throw new Error(`no distro ${name}`);
  const base = basePath(name);
  const inSession = (command: string): string => getSessionPrefix(distro.sessionProcess) + command;

  describe.skipIf(!fs.existsSync(base))(`install.sh on ${name}`, () => {
    let vm: Vm;
    let server: FileServer;
    let tree: PublishedTree | undefined;

    beforeAll(async () => {
      resetLogDir(`test-${name}`);
      tree = publishWorkingTree();
      const routes = { '/install.sh': INSTALLER, ...tree.routes };
      // Only for the real fetch; the guest is a snapshot, so the copy and its keys go with it.
      server = await serveFiles(REAL_SITES ? { ...routes, '/settings.jsonc': SETTINGS } : routes);
      vm = await startVm({ name: `test-${name}`, disk: base, isSnapshot: true });
      await vm.waitForSsh(5 * MINUTE);
      await waitForSession(vm, distro, 5 * MINUTE);
      expect((await vm.run(SUDO_SPY)).code).toBe(0);
      expect((await vm.run(FAKE_INTEL_GPU)).code).toBe(0);
    }, 12 * MINUTE);

    afterAll(async () => {
      await vm?.screenshot('end').catch(() => undefined);
      await vm?.stop();
      await server?.close();
      if (tree) fs.rmSync(tree.dir, { recursive: true, force: true });
    });

    it('starts from a desktop with no Node, pnpm, uv or Brave', async () => {
      const probe =
        'for c in node pnpm uv brave brave-browser; do command -v $c && exit 1; done; true';

      expect((await vm.run(inNewTerminal(probe))).code).toBe(0);
    });

    it(
      'installs with the one command the README gives',
      async () => {
        expect((await vm.run(HOLD_DPKG_LOCK)).code).toBe(0);
        const run = await vm.run(getInstallCommand(server.url), {
          timeoutMs: 40 * MINUTE,
          logName: 'install-1',
        });

        expect(run.code, tail(run)).toBe(0);
        // What `pnpm start` runs; built by the install, so the first start loads it at once.
        expect(
          (await vm.run('test -s ~/postingwatch/dist/postingwatch.mjs')).code,
          'no bundle',
        ).toBe(0);
      },
      41 * MINUTE,
    );

    it('runs as root only the package managers and their repository setup', async () => {
      const calls = await readSudoCalls(vm);

      const programs = calls.map(getSudoProgram);
      expect(
        programs.filter((program) => !ROOT_PROGRAMS.has(program)),
        calls.join('\n'),
      ).toEqual([]);
    });

    it('unpacks PostingWatch from the archive, and installs no git for it', async () => {
      const calls = await readSudoCalls(vm);

      expect((await vm.run(IS_ARCHIVE_INSTALL)).code).toBe(0);
      expect(calls.filter(isGitInstall), calls.join('\n')).toEqual([]);
    });

    it("leaves pnpm, PostingWatch's Node, uv and Podman in a new terminal", async () => {
      const run = await vm.run(
        inNewTerminal(
          'cd ~/postingwatch && pnpm exec node -p process.versions.node && pnpm -v && uv --version && podman --version',
        ),
      );

      expect(run.code, run.output).toBe(0);
      // An interactive bash over SSH warns about job control before any output.
      expect(run.output).toMatch(new RegExp(`^${WANTED_NODE}\\.\\d+\\.\\d+$`, 'm'));
    });

    it('builds the browser container, and installs no Brave beside it', async () => {
      expect((await vm.run('podman image exists postingwatch-browser')).code).toBe(0);
      expect((await vm.run(HAS_BRAVE)).code).not.toBe(0);
    });

    it('adds a PostingWatch entry to the app menu', async () => {
      const validate = `test -f ${ENTRY} && (! command -v desktop-file-validate || desktop-file-validate ${ENTRY})`;

      const run = await vm.run(validate);

      expect(run.code, run.output).toBe(0);
    });

    it(
      'starts PostingWatch and its browser container from that entry, and stops both with Ctrl+C',
      async () => {
        await vm.run(inSession(`${distro.launchEntry} >/dev/null 2>&1 &`), { logName: 'launch' });

        const isUp = await waitFor(vm, HEALTH, true, 3 * MINUTE);
        expect(isUp, 'no API answered on 127.0.0.1:1356 after the launch').toBe(true);
        const hasView = await waitFor(vm, BROWSER_VIEW, true, 3 * MINUTE);
        await vm.screenshot('launched');
        expect(hasView, 'no browser view on 127.0.0.1:1357 after the launch').toBe(true);
        expect((await vm.run(getSettingCheck('intel'))).code, 'not the default').toBe(0);
        await vm.run(STOP_POSTINGWATCH);
        expect(await waitFor(vm, HEALTH, false, MINUTE)).toBe(true);
        expect(await waitFor(vm, BROWSER_VIEW, false, MINUTE)).toBe(true);
        expect(await waitFor(vm, 'pgrep -f "[l]aunch-linux.sh"', false, MINUTE)).toBe(true);
      },
      10 * MINUTE,
    );

    it.skipIf(!REAL_SITES)(
      'fetches the live LinkedIn search and Google sweep in the container, with the developer settings',
      async () => {
        const sites = REAL_SITES ?? { google: '', linkedin: '' };
        const script = getRealFetchScript(server.url, sites, 'intel');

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
        // fourth empty pages (2026-10-11). A listing row of any kind means it got that far.
        const google = report.sites.find((s) => s.site.includes('google'));
        expect(google?.listing, JSON.stringify(google)).toBeTruthy();
      },
      61 * MINUTE,
    );

    // From a terminal opened after the install, as a user would, so pnpm is on PATH.
    it(
      'runs again, updating PostingWatch in place, with no sudo and nothing reinstalled',
      async () => {
        expect((await vm.run(PLANT_REMOVED_FILE)).code).toBe(0);

        const run = await vm.run(inNewTerminal(getInstallCommand(server.url)), {
          timeoutMs: 15 * MINUTE,
          logName: 'install-2',
        });

        expect(run.code, tail(run)).toBe(0);
        expect(run.output).toMatch(/pnpm \S+ found/);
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

        const run = await vm.run(inNewTerminal(getUnpackedInstallCommand(server.url)), {
          timeoutMs: 15 * MINUTE,
          logName: 'install-3',
        });

        expect(run.code, tail(run)).toBe(0);
        expect(run.output).toMatch(COPIED_FROM_DOWNLOADS);
        expect(run.output).toMatch(REBUILT_BUNDLE);
        expect((await vm.run(IS_UPDATED_IN_PLACE)).code).toBe(0);
        expect((await vm.run(IS_COPY_UNTOUCHED)).code).toBe(0);
      },
      16 * MINUTE,
    );

    // The way back: the desktop's own browser, which this install never had.
    it(
      'installs Brave on a rerun once the settings say the desktop, as root only through packages',
      async () => {
        expect((await vm.run(REAL_GPU)).code).toBe(0);
        expect((await vm.run(getSettingEdit('off'))).code).toBe(0);
        expect((await vm.run(HOLD_DPKG_LOCK)).code).toBe(0);

        const run = await vm.run(inNewTerminal(getInstallCommand(server.url)), {
          timeoutMs: 40 * MINUTE,
          logName: 'install-desktop',
        });

        expect(run.code, tail(run)).toBe(0);
        expect((await vm.run(HAS_BRAVE)).code).toBe(0);
        const calls = await readSudoCalls(vm);
        const programs = calls.map(getSudoProgram);
        expect(
          programs.filter((program) => !ROOT_PROGRAMS.has(program)),
          calls.join('\n'),
        ).toEqual([]);
      },
      41 * MINUTE,
    );

    it(
      'passes the whole e2e suite with that Brave, in the desktop session',
      async () => {
        const run = await vm.run(inSession(inNewTerminal(`cd ~/postingwatch && ${E2E_COMMAND}`)), {
          timeoutMs: 40 * MINUTE,
          logName: 'e2e',
        });

        expect(run.code, tail(run)).toBe(0);
      },
      41 * MINUTE,
    );
  });
}
