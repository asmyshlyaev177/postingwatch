// `pnpm vm:base <distro>`: installs a distro's desktop, or Windows 11, unattended from its ISO into
// bases/<distro>.qcow2, the clean machine every install test starts from. One build takes 15-60 min.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DISTROS, getPostInstall, TEST_PASSWORD, type Distro } from './distros.js';
import { finishOffline } from './offline-finish.js';
import { serveFiles } from './serve.js';
import { basePath, ensureSshKey, isoPath, resetLogDir, startVm, type Vm } from './vm.js';
import { waitForSession } from './session.js';
import { getWindowsIsoUrl, getWindowsSeedFiles, waitForDesktop, WINDOWS_ISO } from './windows.js';

const INSTALL_TIMEOUT_MS = 120 * 60_000;
const say = (message: string): void => console.log(`[vm:base] ${message}`);

function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

function extractBoot(distro: Distro, iso: string): { dir: string; kernel: string; initrd: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `postingwatch-${distro.name}-boot-`));
  run('bsdtar', ['-xf', iso, '-C', dir, distro.kernel, distro.initrd]);
  return { dir, kernel: path.join(dir, distro.kernel), initrd: path.join(dir, distro.initrd) };
}

function writeSeed(distro: Distro, url: string, dir: string): void {
  const passwordHash = run('openssl', ['passwd', '-6', TEST_PASSWORD]).trim();
  const files = distro.getSeedFiles({ url, sshKey: ensureSshKey(), passwordHash });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
}

/** Screenshots every five minutes, so a stuck installer shows where it stopped. */
async function waitForInstaller(vm: Vm): Promise<void> {
  const deadline = Date.now() + INSTALL_TIMEOUT_MS;
  for (let shot = 0; Date.now() < deadline; shot++) {
    const done = await Promise.race([vm.exited.then(() => true), sleep(300_000).then(() => false)]);
    if (done) return;
    await vm.screenshot(`install-${String(shot).padStart(2, '0')}`).catch(() => undefined);
  }
  await vm.stop();
  throw new Error(`the installer did not power off within ${INSTALL_TIMEOUT_MS / 60_000} min`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Downloads the ISO once; an interrupted download resumes. */
async function getIso(name: string, getUrl: () => string | Promise<string>): Promise<string> {
  const iso = isoPath(name);
  if (fs.existsSync(iso)) return iso;
  fs.mkdirSync(path.dirname(iso), { recursive: true });
  const url = await getUrl();
  say(`downloading ${url}`);
  const partial = `${iso}.partial`;
  const download = spawnSync('curl', ['-fL', '--retry', '5', '-C', '-', '-o', partial, url], {
    stdio: 'inherit',
  });
  if (download.status !== 0) throw new Error(`could not download ${url}`);
  fs.renameSync(partial, iso);
  return iso;
}

async function install(distro: Distro, disk: string): Promise<void> {
  const iso = await getIso(distro.iso, () => distro.isoUrl);
  const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-seed-'));
  const server = await serveFiles({ '/seed': seedDir });
  const url = `${server.url}/seed`;
  writeSeed(distro, url, seedDir);
  const boot = extractBoot(distro, iso);
  say(`installing ${distro.name} from ${distro.iso}; watch it on VNC at 127.0.0.1:5900+`);
  const vm = await startVm({
    name: `base-${distro.name}`,
    disk,
    isSnapshot: false,
    cdroms: [iso],
    kernel: { kernel: boot.kernel, initrd: boot.initrd, append: distro.getAppend(url, iso) },
  });
  try {
    await waitForInstaller(vm);
  } finally {
    await server.close();
    for (const dir of [seedDir, boot.dir]) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** The first boot: the desktop must log in by itself and SSH must answer. */
async function checkFirstBoot(distro: Distro, disk: string): Promise<void> {
  const vm = await startVm({ name: `base-${distro.name}`, disk, isSnapshot: false });
  try {
    await vm.waitForSsh(10 * 60_000);
    await waitForSession(vm, distro, 5 * 60_000);
    await vm.screenshot('first-boot');
    await vm.run('sudo systemctl poweroff', { logName: 'first-boot' });
    await Promise.race([vm.exited, sleep(120_000)]);
  } finally {
    await vm.stop();
  }
}

async function buildDistro(distro: Distro, disk: string): Promise<void> {
  await install(distro, disk);
  if (distro.isFinishedOffline) {
    say('writing the post-install script into the installed disk');
    finishOffline(disk, getPostInstall({ url: '', sshKey: ensureSshKey(), passwordHash: '' }));
  }
  say('installed; checking the first boot');
  await checkFirstBoot(distro, disk);
}

/** Setup reads its answer file and SetupComplete script from a second CD, and the first logon
 *  powers the machine off. */
async function buildWindows(disk: string): Promise<void> {
  const iso = await getIso(WINDOWS_ISO, getWindowsIsoUrl);
  const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postingwatch-seed-'));
  try {
    for (const [name, text] of Object.entries(getWindowsSeedFiles(ensureSshKey()))) {
      fs.writeFileSync(path.join(seedDir, name), text);
    }
    const seedIso = path.join(seedDir, 'seed.iso');
    run('bsdtar', [
      '-cf',
      seedIso,
      '--format',
      'iso9660',
      '-C',
      seedDir,
      ...fs.readdirSync(seedDir),
    ]);
    say(`installing Windows from ${WINDOWS_ISO}; watch it on VNC at 127.0.0.1:5900+`);
    const vm = await startVm({
      name: 'base-windows',
      disk,
      isSnapshot: false,
      os: 'windows',
      cdroms: [iso, seedIso],
    });
    await waitForInstaller(vm);
  } finally {
    fs.rmSync(seedDir, { recursive: true, force: true });
  }
  say('installed; checking the first boot');
  const vm = await startVm({ name: 'base-windows', disk, isSnapshot: false, os: 'windows' });
  try {
    await vm.waitForSsh(15 * 60_000);
    await waitForDesktop(vm, 15 * 60_000);
    await vm.screenshot('first-boot');
    await vm.run('Stop-Computer -Force', { logName: 'first-boot' });
    await Promise.race([vm.exited, sleep(180_000)]);
  } finally {
    await vm.stop();
  }
}

async function main(): Promise<void> {
  const name = process.argv[2] ?? '';
  const distro = DISTROS[name];
  if (!distro && name !== 'windows') {
    throw new Error(`usage: pnpm vm:base <${[...Object.keys(DISTROS), 'windows'].join('|')}>`);
  }
  const disk = basePath(name);
  resetLogDir(`base-${name}`);
  const partial = `${disk}.partial`;
  fs.mkdirSync(path.dirname(disk), { recursive: true });
  // Windows 11 Setup wants 64 GB; qcow2 takes only what is written.
  run('qemu-img', ['create', '-q', '-f', 'qcow2', partial, distro ? '40G' : '64G']);
  const started = Date.now();
  await (distro ? buildDistro(distro, partial) : buildWindows(partial));
  fs.renameSync(partial, disk);
  say(`${disk} is ready (${Math.round((Date.now() - started) / 60_000)} min)`);
}

await main();
