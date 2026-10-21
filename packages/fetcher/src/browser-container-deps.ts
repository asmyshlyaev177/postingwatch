/**
 * What `BROWSER_CONTAINER` needs from this machine, checked before the image is built, with a fix
 * for each thing missing and one prompt for an AI coding agent covering all of them.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { ContainerCheck } from '@postingwatch/api/contract';
import type { BrowserContainerMode } from '@postingwatch/core/browser-container-modes';
import { config } from '@postingwatch/core/config';
import {
  findRenderNode,
  isImageCurrent,
  listRenderNodeVendors,
  RENDER_NODE_VENDORS,
} from './browser-container.js';

export type GpuMode = Exclude<BrowserContainerMode, 'off'>;

/** `code` is null when the command could not start at all, e.g. not on PATH. */
export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface DepsProbes {
  platform: NodeJS.Platform;
  readOsRelease: () => string | null;
  runCommand: (cmd: string, args: string[]) => Promise<CommandResult>;
  sysfsRoot: string;
  getFreeBytes: (dir: string) => Promise<number>;
  uid: number | undefined;
  user: string;
  isImageBuilt: () => Promise<boolean>;
}

export interface MachineInfo {
  osName: string;
  user: string;
  uid: number | undefined;
}

const CONTAINER_UID = 1000;
// The image is ~6 GB once built, and the layers it downloads sit beside it while it unpacks.
const DISK_NEEDED_BYTES = 8e9;
const COMMAND_TIMEOUT_MS = 15_000;

const runCommand = (cmd: string, args: string[]): Promise<CommandResult> =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: COMMAND_TIMEOUT_MS }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
      resolve({ code, stdout, stderr: stderr || (err?.message ?? '') });
    });
  });

const readOsRelease = (): string | null => {
  try {
    return fs.readFileSync('/etc/os-release', 'utf8');
  } catch {
    return null;
  }
};

const getFreeBytes = async (dir: string): Promise<number> => {
  const stats = await fs.promises.statfs(dir);
  return stats.bavail * stats.bsize;
};

export const realProbes: DepsProbes = {
  platform: process.platform,
  readOsRelease,
  runCommand,
  sysfsRoot: '/sys/class/drm',
  getFreeBytes,
  uid: process.getuid?.(),
  user: os.userInfo().username,
  isImageBuilt: () => isImageCurrent(),
};

// ── The distribution, for the install commands ──────────────────────────────

type Distro = 'arch' | 'debian' | 'fedora' | 'other';

const DISTRO_OF: Record<string, Distro> = {
  arch: 'arch',
  debian: 'debian',
  ubuntu: 'debian',
  fedora: 'fedora',
};

function parseOsRelease(text: string | null): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of (text ?? '').split('\n')) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (match) fields[match[1]!] = match[2]!.replace(/^["']|["']$/g, '');
  }
  return fields;
}

/** ID first, then each ID_LIKE: Omarchy is `ID=omarchy`, `ID_LIKE=arch`. */
function getDistro(osRelease: string | null): Distro {
  const fields = parseOsRelease(osRelease);
  const ids = [fields.ID ?? '', ...(fields.ID_LIKE ?? '').split(/\s+/)];
  return ids.map((id) => DISTRO_OF[id]).find((d) => d !== undefined) ?? 'other';
}

export function getMachineInfo(probes: DepsProbes = realProbes): MachineInfo {
  const fields = parseOsRelease(probes.readOsRelease());
  const osName = fields.PRETTY_NAME ?? fields.NAME ?? probes.platform;
  return { osName, user: probes.user, uid: probes.uid };
}

// ── One check each ──────────────────────────────────────────────────────────

const firstLine = (text: string): string => text.trim().split('\n')[0]?.trim() ?? '';

const ok = (id: ContainerCheck['id'], title: string, detail: string | null): ContainerCheck => ({
  id,
  status: 'ok',
  title,
  detail,
  fix: null,
});

const missing = (
  id: ContainerCheck['id'],
  title: string,
  detail: string,
  fix: string,
): ContainerCheck => ({ id, status: 'missing', title, detail, fix });

const TITLES = {
  platform: 'Linux',
  'docker-cli': 'Docker is installed',
  'docker-daemon': 'Docker is running and usable without sudo',
  disk: 'Free disk space for the image',
  uid: 'Your user id matches the container user',
} as const;

const DOCKER_INSTALL: Record<Distro, string> = {
  arch: 'sudo pacman -S docker',
  debian:
    "sudo apt install docker.io\nOr use Docker's own packages: https://docs.docker.com/engine/install/",
  fedora: 'sudo dnf install moby-engine',
  other: 'Follow https://docs.docker.com/engine/install/ for your distribution.',
};

const START_DOCKER = 'Start Docker now and at every boot:\nsudo systemctl enable --now docker';
const JOIN_DOCKER_GROUP =
  'Let your user run Docker without sudo:\nsudo usermod -aG docker $USER\n' +
  'Then log out and back in.\n' +
  'Members of the docker group can control Docker, which gives them root on this machine.';

function getPlatformCheck(platform: NodeJS.Platform): ContainerCheck {
  if (platform === 'linux') return ok('platform', TITLES.platform, 'linux');
  const fix =
    'Container mode needs Linux: it hands the GPU to the container through /dev/dri or the NVIDIA runtime.\n' +
    'Set the browser container back to off in Settings, Main, Browser.';
  return missing('platform', TITLES.platform, `This machine runs ${platform}.`, fix);
}

async function checkDockerCli(probes: DepsProbes): Promise<ContainerCheck> {
  const result = await probes.runCommand('docker', ['--version']);
  if (result.code === 0) return ok('docker-cli', TITLES['docker-cli'], firstLine(result.stdout));
  const detail = result.code === null ? 'docker was not found on PATH.' : firstLine(result.stderr);
  const install = DOCKER_INSTALL[getDistro(probes.readOsRelease())];
  const fix = `Install Docker Engine:\n${install}\n${START_DOCKER}\n${JOIN_DOCKER_GROUP}`;
  return missing('docker-cli', TITLES['docker-cli'], detail, fix);
}

function getDaemonFix(stderr: string): string {
  if (/permission denied/i.test(stderr)) return JOIN_DOCKER_GROUP;
  if (/Cannot connect to the Docker daemon/i.test(stderr)) return START_DOCKER;
  return `Docker answered with an error. See how it runs with:\nsudo systemctl status docker\n${START_DOCKER}`;
}

async function checkDockerDaemon(probes: DepsProbes): Promise<ContainerCheck> {
  const result = await probes.runCommand('docker', ['version', '--format', '{{.Server.Version}}']);
  const title = TITLES['docker-daemon'];
  if (result.code === 0) return ok('docker-daemon', title, `Docker Engine ${result.stdout.trim()}`);
  const detail = firstLine(result.stderr) || `docker version exited with code ${result.code}`;
  return missing('docker-daemon', title, detail, getDaemonFix(result.stderr));
}

// ── The GPU ─────────────────────────────────────────────────────────────────

const VENDOR_NAMES: Record<string, string> = {
  '0x10de': 'NVIDIA',
  [RENDER_NODE_VENDORS.amd.id]: RENDER_NODE_VENDORS.amd.name,
  [RENDER_NODE_VENDORS.intel.id]: RENDER_NODE_VENDORS.intel.name,
};

const NVIDIA_TITLE = 'The NVIDIA GPU can be handed to containers';
const DRIVER_FIX =
  'Install the NVIDIA driver from your distribution and reboot. nvidia-smi should then list the GPU.';
const TOOLKIT_GUIDE =
  'https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html';

function getToolkitFix(distro: Distro): string {
  const install =
    distro === 'arch'
      ? 'sudo pacman -S nvidia-container-toolkit'
      : `Install nvidia-container-toolkit as this guide shows: ${TOOLKIT_GUIDE}`;
  return (
    `Install the NVIDIA Container Toolkit:\n${install}\n` +
    'Then point Docker at it and restart Docker:\n' +
    'sudo nvidia-ctk runtime configure --runtime=docker\nsudo systemctl restart docker'
  );
}

// Either the nvidia runtime or an nvidia.com/gpu CDI device lets `--gpus all` work.
const hasNvidiaToolkit = (info: string): boolean =>
  /^\s*Runtimes:.*\bnvidia\b/m.test(info) || info.includes('nvidia.com/gpu');

async function checkToolkit(probes: DepsProbes, hasDaemon: boolean): Promise<boolean | null> {
  if (!hasDaemon) return null;
  const info = await probes.runCommand('docker', ['info']);
  return hasNvidiaToolkit(info.stdout);
}

function describeToolkit(hasToolkit: boolean | null): string {
  if (hasToolkit === null) return 'The container toolkit is checked once Docker is running.';
  if (hasToolkit) return 'Docker has the NVIDIA runtime.';
  return 'Docker lists no nvidia runtime and no nvidia.com/gpu device.';
}

async function checkNvidia(probes: DepsProbes, hasDaemon: boolean): Promise<ContainerCheck> {
  const smi = await probes.runCommand('nvidia-smi', ['-L']);
  const hasDriver = smi.code === 0;
  const hasToolkit = await checkToolkit(probes, hasDaemon);
  const driverDetail = hasDriver
    ? firstLine(smi.stdout).replace(/\s*\(UUID:.*\)$/, '')
    : `nvidia-smi failed: ${firstLine(smi.stderr) || 'not found'}`;
  const detail = `${driverDetail}\n${describeToolkit(hasToolkit)}`;
  const fixes = [
    ...(hasDriver ? [] : [DRIVER_FIX]),
    ...(hasToolkit === false ? [getToolkitFix(getDistro(probes.readOsRelease()))] : []),
  ];
  if (fixes.length === 0) return ok('gpu', NVIDIA_TITLE, detail);
  return missing('gpu', NVIDIA_TITLE, detail, fixes.join('\n'));
}

function describeRenderNodes(sysfsRoot: string): string {
  const nodes = listRenderNodeVendors(sysfsRoot);
  if (nodes.length === 0) return `No render nodes in ${sysfsRoot}.`;
  const found = nodes.map(({ node, vendor }) => {
    const name = vendor ? (VENDOR_NAMES[vendor] ?? 'unknown vendor') : 'no vendor';
    return `${node} (${name}, ${vendor ?? '?'})`;
  });
  return `${found.join(', ')}.`;
}

function checkRenderNode(mode: 'amd' | 'intel', sysfsRoot: string): ContainerCheck {
  const { id, name } = RENDER_NODE_VENDORS[mode];
  const title = `An ${name} GPU render node`;
  const node = findRenderNode(mode, sysfsRoot);
  if (node) return ok('gpu', title, `${node} (${name})`);
  const fix =
    `No ${name} GPU was found (vendor ${id} under ${sysfsRoot}).\n` +
    'Pick the GPU this machine has in Settings, Main, Browser, or set it to off.\n' +
    `If this machine does have an ${name} GPU, its kernel driver is not loaded.`;
  return missing('gpu', title, describeRenderNodes(sysfsRoot), fix);
}

function checkGpu(mode: GpuMode, probes: DepsProbes, hasDaemon: boolean): Promise<ContainerCheck> {
  if (mode === 'nvidia') return checkNvidia(probes, hasDaemon);
  return Promise.resolve(checkRenderNode(mode, probes.sysfsRoot));
}

// ── Disk and uid ────────────────────────────────────────────────────────────

const toGb = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

async function readDockerRoot(probes: DepsProbes): Promise<string | null> {
  const result = await probes.runCommand('docker', ['info', '--format', '{{.DockerRootDir}}']);
  return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/** Null once the image is built: a rebuild from cache needs little room. */
async function checkDisk(probes: DepsProbes): Promise<ContainerCheck | null> {
  if (await probes.isImageBuilt()) return null;
  const root = await readDockerRoot(probes);
  const free = root ? await probes.getFreeBytes(root).catch(() => null) : null;
  if (root === null || free === null) return ok('disk', TITLES.disk, 'not checked');
  const detail = `${toGb(free)} free at ${root}.`;
  if (free >= DISK_NEEDED_BYTES) return ok('disk', TITLES.disk, detail);
  const fix =
    `Free at least ${toGb(DISK_NEEDED_BYTES)} on the disk that holds ${root}: the image is about 6 GB.\n` +
    'docker system df shows what Docker itself takes.';
  return missing('disk', TITLES.disk, detail, fix);
}

function checkUid(uid: number | undefined): ContainerCheck {
  if (uid === undefined || uid === CONTAINER_UID) return ok('uid', TITLES.uid, `uid ${uid ?? '?'}`);
  const dir = config.containerProfileRoot;
  const fix =
    `The container runs as uid ${CONTAINER_UID}, so it may not be able to write ${dir}.\n` +
    `If the browsers fail to start, let uid ${CONTAINER_UID} write there:\n` +
    `sudo setfacl -R -m u:${CONTAINER_UID}:rwX,d:u:${CONTAINER_UID}:rwX ${dir}`;
  return { id: 'uid', status: 'warn', title: TITLES.uid, detail: `You are uid ${uid}.`, fix };
}

/** Checks that need the Docker daemon are left out while it is unreachable, rather than failing too. */
export async function checkContainerDeps(
  mode: GpuMode,
  probes: DepsProbes = realProbes,
): Promise<ContainerCheck[]> {
  const platform = getPlatformCheck(probes.platform);
  // Nothing else can help off Linux.
  if (platform.status !== 'ok') return [platform];
  const cli = await checkDockerCli(probes);
  const daemon = cli.status === 'ok' ? await checkDockerDaemon(probes) : null;
  const hasDaemon = daemon?.status === 'ok';
  const gpu = await checkGpu(mode, probes, hasDaemon);
  const disk = hasDaemon ? await checkDisk(probes) : null;
  return [platform, cli, daemon, gpu, disk, checkUid(probes.uid)].filter(
    (check): check is ContainerCheck => check !== null,
  );
}

// ── The prompt for an AI coding agent ───────────────────────────────────────

const NEEDS: Record<GpuMode, string> = {
  nvidia: 'The NVIDIA GPU handed to containers through the NVIDIA Container Toolkit.',
  amd: "The AMD GPU's render node (/dev/dri/renderD*), which the container gets with --device.",
  intel: "The Intel GPU's render node (/dev/dri/renderD*), which the container gets with --device.",
};

const VERIFY: Record<GpuMode, string> = {
  nvidia: 'docker run --rm --gpus all ubuntu nvidia-smi (lists the GPU)',
  amd: 'ls -l /dev/dri/render* (lists an AMD render node)',
  intel: 'ls -l /dev/dri/render* (lists an Intel render node)',
};

const describeCheck = (check: ContainerCheck, i: number): string =>
  `${i + 1}. ${check.title} (${check.status})\nFound: ${check.detail ?? 'nothing'}\nFix:\n${check.fix ?? ''}`;

export function getAgentPrompt(
  mode: GpuMode,
  checks: ContainerCheck[],
  machine: MachineInfo,
): string | null {
  if (!checks.some((check) => check.status === 'missing')) return null;
  const problems = checks.filter((check) => check.status !== 'ok').map(describeCheck);
  return [
    `PostingWatch runs its browsers in a Docker container (BROWSER_CONTAINER=${mode}). Set up this machine so it can.`,
    `It needs:\n- Docker Engine, usable by this user without sudo.\n- ${NEEDS[mode]}`,
    `Machine: ${machine.osName}, user ${machine.user}, uid ${machine.uid ?? 'unknown'}.`,
    `What the check found:\n\n${problems.join('\n\n')}`,
    `When you are done, check with:\n- docker version (shows a Server section, without sudo)\n- ${VERIFY[mode]}`,
    "Explain each sudo command before you run it. Do not edit PostingWatch's files.",
  ].join('\n\n');
}
