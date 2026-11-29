// install.ps1 on a fresh Windows 11 desktop, piped from the host as the README tells a user to, then
// everything a user does next. The steps run in order on one guest, each in the desktop session.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { getWindowsRealFetchScript, parseReport, readRealSites, SETTINGS } from './real-fetch.js';
import {
  publishWorkingTree,
  serveFiles,
  WINDOWS_INSTALLER,
  type FileServer,
  type PublishedTree,
} from './serve.js';
import { basePath, resetLogDir, startVm, tail, waitFor, type Vm } from './vm.js';
import { assertPasswordLasts, inDesktop, waitForDesktop } from './windows.js';

const MINUTE = 60_000;
const NAME = 'windows';
const WANTED_NODE = fs.readFileSync(path.join(import.meta.dirname, '../../.nvmrc'), 'utf8').trim();
const REAL_SITES = readRealSites();
const UAC_EXIT = 97;
const SHORTCUT = "Join-Path ([Environment]::GetFolderPath('Desktop')) 'PostingWatch.lnk'";

/** What a user pastes into PowerShell. */
const getInstallCommand = (
  url: string,
): string => `$env:POSTINGWATCH_ARCHIVE = '${url}/postingwatch.zip'
$env:POSTINGWATCH_START = '0'
irm ${url}/install.ps1 | iex
# An error inside iex ends the installer but not this script, which would exit 0.
if (-not $?) { exit 1 }`;

const CHECKOUT = "Set-Location (Join-Path $HOME 'postingwatch')";

/** Before a rerun: a file the last archive brought and the next one lacks, as when a package is
 *  removed upstream. */
const PLANT_REMOVED_FILE = `${CHECKOUT}
New-Item -ItemType File -Force packages\\removed\\index.ts | Out-Null
Add-Content .postingwatch-files 'packages/removed/index.ts'`;

/** A newer version downloaded by hand: unpacked into Downloads and installed with its own script. */
const getUnpackedInstallCommand = (url: string): string => `$ProgressPreference = 'SilentlyContinue'
$env:POSTINGWATCH_START = '0'
$downloads = Join-Path $HOME 'Downloads'
$copy = Join-Path $downloads 'jobbot-test'
Remove-Item -LiteralPath $copy -Recurse -Force -ErrorAction SilentlyContinue
$zip = Join-Path $downloads 'postingwatch.zip'
Invoke-WebRequest '${url}/postingwatch.zip' -OutFile $zip -UseBasicParsing
Expand-Archive -LiteralPath $zip -DestinationPath $downloads -Force
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $copy 'install.ps1')
exit $LASTEXITCODE`;

/** The installer of a copy unpacked by hand installed nothing into that copy. */
const IS_COPY_UNTOUCHED = `$copy = Join-Path $HOME 'Downloads\\jobbot-test'
if ((Test-Path (Join-Path $copy 'node_modules')) -or (Test-Path (Join-Path $copy '.postingwatch-files'))) { exit 1 }`;

/** After that rerun: the dropped file is gone, and the settings and store PostingWatch wrote stay. */
const IS_UPDATED_IN_PLACE = `${CHECKOUT}
if ((Test-Path packages\\removed\\index.ts) -or -not (Test-Path settings.jsonc) -or -not (Test-Path data)) { exit 1 }`;

const HEALTH = `try { Invoke-WebRequest http://127.0.0.1:1356/api/health -UseBasicParsing -TimeoutSec 5 | Out-Null; exit 0 } catch { exit 1 }`;

// The console the shortcut opened, found by the command its cmd.exe runs.
const FIND_SHORTCUT_CONSOLE = `Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object CommandLine -like '*pnpm start --open*'`;

/** Ctrl+C in the shortcut's console, as a user would press it: this process joins that console and
 *  raises the event there, ignoring it itself. */
const PRESS_CTRL_C = `Add-Type -Namespace Native -Name Console -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern bool FreeConsole();
[DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(System.IntPtr handler, bool add);
[DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint ctrlEvent, uint group);
'@
$console = ${FIND_SHORTCUT_CONSOLE} | Select-Object -First 1
if (-not $console) { Write-Output 'no shortcut console'; exit 1 }
[Native.Console]::FreeConsole() | Out-Null
if (-not [Native.Console]::AttachConsole($console.ProcessId)) { exit 2 }
[Native.Console]::SetConsoleCtrlHandler([System.IntPtr]::Zero, $true) | Out-Null
if (-not [Native.Console]::GenerateConsoleCtrlEvent(0, 0)) { exit 3 }
exit 0`;

/** A double-click on the shortcut, as Explorer runs it: from Explorer's own process, which holds the
 *  environment it had at logon plus the PATH changes installers announce. */
const OPEN_SHORTCUT = `$desktop = [Environment]::GetFolderPath('Desktop')
explorer.exe $desktop
$shell = New-Object -ComObject Shell.Application
foreach ($i in 1..30) {
  $window = $shell.Windows() | Where-Object { $_.Document.Folder.Self.Path -eq $desktop } | Select-Object -First 1
  if ($window) { break }
  Start-Sleep -Seconds 1
}
if (-not $window) { Write-Output 'no Explorer window on the desktop folder'; exit 1 }
$window.Document.Folder.ParseName('PostingWatch.lnk').InvokeVerb('open')
$window.Quit()`;

describe.skipIf(!fs.existsSync(basePath(NAME)))('install.ps1 on Windows 11', () => {
  let vm: Vm;
  let server: FileServer;
  let tree: PublishedTree | undefined;

  beforeAll(async () => {
    resetLogDir(`test-${NAME}`);
    tree = publishWorkingTree();
    const routes = { '/install.ps1': WINDOWS_INSTALLER, ...tree.routes };
    // Only for the real fetch; the guest is a snapshot, so the copy and its keys go with it.
    server = await serveFiles(REAL_SITES ? { ...routes, '/settings.jsonc': SETTINGS } : routes);
    vm = await startVm({
      name: `test-${NAME}`,
      disk: basePath(NAME),
      isSnapshot: true,
      os: 'windows',
    });
    await vm.waitForSsh(10 * MINUTE);
    await assertPasswordLasts(vm);
    await waitForDesktop(vm, 10 * MINUTE);
  }, 22 * MINUTE);

  afterAll(async () => {
    await vm?.screenshot('end').catch(() => undefined);
    await vm?.stop();
    await server?.close();
    if (tree) fs.rmSync(tree.dir, { recursive: true, force: true });
  });

  it('starts from a desktop with no git, Node, pnpm, uv or Brave', async () => {
    const probe = `$found = @(Get-Command git, node, pnpm, uv, nvm -ErrorAction SilentlyContinue).Source
$found += @("$env:ProgramFiles", "$env:LOCALAPPDATA" | ForEach-Object { Join-Path $_ 'BraveSoftware\\Brave-Browser\\Application\\brave.exe' } | Where-Object { Test-Path $_ })
$found
exit $found.Count`;

    const run = await vm.run(inDesktop(probe));

    expect(run.code, run.output).toBe(0);
  });

  it(
    'installs with the one command the README gives, and no UAC prompt',
    async () => {
      const run = await vm.run(inDesktop(getInstallCommand(server.url)), {
        timeoutMs: 40 * MINUTE,
        logName: 'install-1',
      });

      await vm.screenshot('installed');
      expect(run.code, tail(run)).not.toBe(UAC_EXIT);
      expect(run.code, tail(run)).toBe(0);
      // What `pnpm start` runs; built by the install, so the first start loads it at once.
      const bundle = await vm.run(
        `Test-Path (Join-Path $HOME 'postingwatch\\dist\\postingwatch.mjs')`,
      );
      expect(bundle.output.trim(), 'no bundle').toBe('True');
    },
    41 * MINUTE,
  );

  it('unpacks PostingWatch from the archive, and installs no git for it', async () => {
    const probe = `${CHECKOUT}
if ((Test-Path .git) -or -not (Test-Path .postingwatch-files)) { exit 1 }
if (Get-Command git -ErrorAction SilentlyContinue) { exit 2 }`;

    const run = await vm.run(inDesktop(probe));

    expect(run.code, run.output).toBe(0);
  });

  it("leaves pnpm, uv, Brave and PostingWatch's Node for a new terminal, all under the user profile", async () => {
    // pnpm runs scripts on the Node it downloaded for PostingWatch (devEngines), not on one from PATH.
    const probe = `${CHECKOUT}
pnpm exec node -p process.versions.node
"TOOL $(pnpm exec node -p process.execPath)"
foreach ($tool in 'pnpm', 'uv') { "TOOL $((Get-Command $tool -ErrorAction Stop).Source)" }
"TOOL $(Join-Path $env:LOCALAPPDATA 'BraveSoftware\\Brave-Browser\\Application\\brave.exe' | Where-Object { Test-Path $_ })"
"PROFILE $env:USERPROFILE"`;

    const run = await vm.run(inDesktop(probe));

    expect(run.code, run.output).toBe(0);
    expect(run.output).toMatch(new RegExp(`^${WANTED_NODE}\\.\\d+\\.\\d+\\r?$`, 'm'));
    const profile = /^PROFILE (.+?)\r?$/m.exec(run.output)?.[1] ?? '';
    const tools = [...run.output.matchAll(/^TOOL (.*?)\r?$/gm)].map((match) => match[1] ?? '');
    expect(tools, run.output).toHaveLength(4);
    // A per-user install needs no administrator rights; Program Files would have needed them.
    expect(tools.filter((tool) => !tool.toLowerCase().startsWith(profile.toLowerCase()))).toEqual(
      [],
    );
  });

  it('puts a PostingWatch shortcut on the desktop', async () => {
    const run = await vm.run(
      `$link = (New-Object -ComObject WScript.Shell).CreateShortcut((${SHORTCUT}))\n"$($link.TargetPath) $($link.Arguments)"`,
    );

    expect(run.code, run.output).toBe(0);
    expect(run.output).toContain('pnpm start --open');
  });

  it(
    'starts PostingWatch from that shortcut, and stops it with Ctrl+C',
    async () => {
      expect((await vm.run(inDesktop(OPEN_SHORTCUT), { logName: 'launch' })).code).toBe(0);

      const isUp = await waitFor(vm, HEALTH, true, 3 * MINUTE);
      await vm.screenshot('launched');
      expect(isUp, 'no API answered on 127.0.0.1:1356 after the launch').toBe(true);
      const stop = await vm.run(inDesktop(PRESS_CTRL_C), { logName: 'launch' });
      expect(stop.code, stop.output).toBe(0);
      expect(await waitFor(vm, HEALTH, false, MINUTE)).toBe(true);
      // An exit after Ctrl+C is not a clean one, so the window stays open, as after an error.
      await vm.run(
        `${FIND_SHORTCUT_CONSOLE} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
      );
    },
    6 * MINUTE,
  );

  it(
    'passes the e2e suite in the desktop session, all but WebGL',
    async () => {
      const run = await vm.run(
        // QEMU has no 3D driver for a Windows guest, so its WebGL tests are skipped, and the CPU draws
        // every page: at seven files side by side, one wait ran out each run, a different one each
        // time, in four of five runs (2026-10-11).
        inDesktop(
          "$env:POSTINGWATCH_E2E_NO_GPU = '1'; Set-Location (Join-Path $HOME 'postingwatch'); pnpm test:e2e --maxWorkers 4",
        ),
        {
          timeoutMs: 40 * MINUTE,
          logName: 'e2e',
        },
      );

      expect(run.code, tail(run)).toBe(0);
    },
    41 * MINUTE,
  );

  // Brave signs in with an empty password to learn whether the account has one, and Windows locks
  // the account after ten failed sign-ins in ten minutes; the sidecar answers for it (sidecar.py).
  it('leaves no failed Windows sign-in behind', async () => {
    const failures = `@(Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = 4625 } -ErrorAction SilentlyContinue |
  Where-Object { $_.Properties[18].Value -like '*\\brave.exe' }).Count`;

    const run = await vm.run(failures);

    expect(run.output.trim(), run.output).toBe('0');
  });

  it.skipIf(!REAL_SITES)(
    'fetches the live LinkedIn search and Google sweep with the developer settings',
    async () => {
      const script = getWindowsRealFetchScript(
        server.url,
        REAL_SITES ?? { google: '', linkedin: '' },
      );

      const run = await vm.run(inDesktop(script), {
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
    'runs again, updating PostingWatch in place, with nothing reinstalled',
    async () => {
      expect((await vm.run(PLANT_REMOVED_FILE)).code).toBe(0);

      const run = await vm.run(inDesktop(getInstallCommand(server.url)), {
        timeoutMs: 15 * MINUTE,
        logName: 'install-2',
      });

      expect(run.code, tail(run)).toBe(0);
      expect(run.output).toMatch(/pnpm \S+ found/);
      expect(run.output).not.toMatch(/Installing (git|pnpm)|with winget/);
      // Unpacked files are newer than the last build, so `pnpm start --prepare` rebuilds from them.
      expect(run.output).toMatch(/building dist.postingwatch\.mjs/);
      expect((await vm.run(IS_UPDATED_IN_PLACE)).code).toBe(0);
    },
    16 * MINUTE,
  );

  it(
    'installs a newer version unpacked by hand into the same folder, keeping settings and data',
    async () => {
      expect((await vm.run(PLANT_REMOVED_FILE)).code).toBe(0);

      const run = await vm.run(inDesktop(getUnpackedInstallCommand(server.url)), {
        timeoutMs: 15 * MINUTE,
        logName: 'install-3',
      });

      expect(run.code, tail(run)).toBe(0);
      expect(run.output).toMatch(
        /Copying PostingWatch from \S+\\Downloads\\jobbot-test into \S+\\postingwatch/,
      );
      expect(run.output).toMatch(/building dist.postingwatch\.mjs/);
      expect((await vm.run(IS_UPDATED_IN_PLACE)).code).toBe(0);
      expect((await vm.run(IS_COPY_UNTOUCHED)).code).toBe(0);
    },
    16 * MINUTE,
  );
});
