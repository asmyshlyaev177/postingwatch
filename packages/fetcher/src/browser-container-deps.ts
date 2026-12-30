/**
 * What `BROWSER_CONTAINER` needs from this machine, checked before the image is built, with a fix
 * for each thing missing and one prompt for an AI coding agent covering all of them. A first start
 * picks its default with the same checks.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { ContainerCheck } from '@postingwatch/api/contract';
import type { BrowserContainerMode } from '@postingwatch/core/browser-container-modes';
import { config, settingsFile } from '@postingwatch/core/config';
import {
  findRenderNode,
  hasPodmanMachine,
  isImageCurrent,
  listRenderNodeVendors,
  RENDER_NODE_VENDORS,
  startPodmanMachine,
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
  user: string;
  isImageBuilt: () => Promise<boolean>;
  startMachine: () => Promise<void>;
  home: string;
}

export interface MachineInfo {
  osName: string;
  user: string;
}

// The image, Podman's copy of it under the user's ids, and the layers it downloads while they unpack.
const DISK_NEEDED_BYTES = 10e9;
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
  user: os.userInfo().username,
  isImageBuilt: () => isImageCurrent(),
  startMachine: startPodmanMachine,
  home: os.homedir(),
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
  return { osName, user: probes.user };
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
  platform: 'Linux, which a GPU in the container needs',
  podman: 'Podman is installed',
  machine: "Podman's virtual machine runs",
  subuid: 'Your user has a range of user ids for containers',
  disk: 'Free disk space for the image',
} as const;

const PODMAN_INSTALL: Record<Distro, string> = {
  arch: 'sudo pacman -S podman',
  debian: 'sudo apt install podman',
  fedora: 'sudo dnf install podman',
  other: 'Follow https://podman.io/docs/installation for your distribution.',
};

// The first release whose keep-id takes a uid, which is what keeps the profiles yours.
const PODMAN_MIN = { major: 4, minor: 3 };

function getPlatformCheck(platform: NodeJS.Platform): ContainerCheck {
  if (platform === 'linux') return ok('platform', TITLES.platform, 'linux');
  const fix =
    'Only Linux hands its GPU to a container. In Settings, Main, Browser, pick the container without a GPU.';
  return missing('platform', TITLES.platform, `This machine runs ${platform}.`, fix);
}

function isPodmanNewEnough(version: string): boolean {
  const [major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);
  return major > PODMAN_MIN.major || (major === PODMAN_MIN.major && minor >= PODMAN_MIN.minor);
}

async function checkPodman(probes: DepsProbes): Promise<ContainerCheck> {
  const result = await probes.runCommand('podman', ['--version']);
  const install = hasPodmanMachine(probes.platform)
    ? "Run PostingWatch's installer again, or follow https://podman.io/docs/installation."
    : PODMAN_INSTALL[getDistro(probes.readOsRelease())];
  if (result.code !== 0) {
    const detail =
      result.code === null ? 'podman was not found on PATH.' : firstLine(result.stderr);
    return missing('podman', TITLES.podman, detail, `Install Podman:\n${install}`);
  }
  const version = firstLine(result.stdout);
  if (isPodmanNewEnough(version)) return ok('podman', TITLES.podman, version);
  const fix =
    `PostingWatch needs Podman ${PODMAN_MIN.major}.${PODMAN_MIN.minor} or newer. Upgrade it, or your system if it has no newer one:\n` +
    install;
  return missing('podman', TITLES.podman, version, fix);
}

/** Off after each restart of the computer, so it is started here rather than reported. */
async function checkMachine(probes: DepsProbes): Promise<ContainerCheck> {
  try {
    await probes.startMachine();
    return ok('machine', TITLES.machine, null);
  } catch (err) {
    const fix =
      'Make it if there is none, then start it:\npodman machine init\npodman machine start';
    const reason = err instanceof Error ? err.message : String(err);
    return missing('machine', TITLES.machine, reason.trim(), fix);
  }
}

/** An account made before its distribution handed these out has none, and no image unpacks for it. */
async function checkSubuid(probes: DepsProbes): Promise<ContainerCheck> {
  const format = '{{len .Host.IDMappings.UIDMap}}';
  const result = await probes.runCommand('podman', ['info', '--format', format]);
  if (result.code !== 0) {
    const fix = 'Podman answered with an error. Run podman info to see all of it.';
    return missing('subuid', TITLES.subuid, firstLine(result.stderr), fix);
  }
  // One entry is the user alone; the second is the range.
  if (Number(result.stdout.trim()) > 1) return ok('subuid', TITLES.subuid, null);
  const fix =
    'Give your user a range, then have Podman read it:\n' +
    'sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 $USER\n' +
    'podman system migrate';
  return missing('subuid', TITLES.subuid, 'None in /etc/subuid.', fix);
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
    'Then describe the GPU to Podman:\n' +
    'sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml'
  );
}

async function hasNvidiaDevice(probes: DepsProbes): Promise<boolean> {
  const devices = await probes.runCommand('nvidia-ctk', ['cdi', 'list']);
  return devices.stdout.split('\n').some((line) => line.trim() === 'nvidia.com/gpu=all');
}

async function checkNvidia(probes: DepsProbes): Promise<ContainerCheck> {
  const smi = await probes.runCommand('nvidia-smi', ['-L']);
  const hasDriver = smi.code === 0;
  const hasToolkit = await hasNvidiaDevice(probes);
  const driverDetail = hasDriver
    ? firstLine(smi.stdout).replace(/\s*\(UUID:.*\)$/, '')
    : `nvidia-smi failed: ${firstLine(smi.stderr) || 'not found'}`;
  const toolkitDetail = hasToolkit
    ? 'Podman can hand it over as nvidia.com/gpu=all.'
    : 'nvidia-ctk cdi list names no nvidia.com/gpu=all device.';
  const fixes = [
    ...(hasDriver ? [] : [DRIVER_FIX]),
    ...(hasToolkit ? [] : [getToolkitFix(getDistro(probes.readOsRelease()))]),
  ];
  const detail = `${driverDetail}\n${toolkitDetail}`;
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

async function checkGpu(mode: GpuMode, probes: DepsProbes): Promise<ContainerCheck | null> {
  if (mode === 'software') return null;
  if (mode === 'nvidia') return checkNvidia(probes);
  return checkRenderNode(mode, probes.sysfsRoot);
}

// ── Disk ────────────────────────────────────────────────────────────────────

const toGb = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

async function readImageRoot(probes: DepsProbes): Promise<string | null> {
  // The machine's own disk is a file that grows under the user's folder.
  if (hasPodmanMachine(probes.platform)) return probes.home;
  const result = await probes.runCommand('podman', ['info', '--format', '{{.Store.GraphRoot}}']);
  return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

/** Null once the image is built: a rebuild from cache needs little room. */
async function checkDisk(probes: DepsProbes): Promise<ContainerCheck | null> {
  if (await probes.isImageBuilt()) return null;
  const root = await readImageRoot(probes);
  const free = root ? await probes.getFreeBytes(root).catch(() => null) : null;
  if (root === null || free === null) return ok('disk', TITLES.disk, 'not checked');
  const detail = `${toGb(free)} free at ${root}.`;
  if (free >= DISK_NEEDED_BYTES) return ok('disk', TITLES.disk, detail);
  const fix =
    `Free at least ${toGb(DISK_NEEDED_BYTES)} on the disk that holds ${root}: the image takes about 8 GB.\n` +
    'podman system df shows what Podman itself takes.';
  return missing('disk', TITLES.disk, detail, fix);
}

/** What Podman needs beside itself to run a container. */
const checkRuntime = (probes: DepsProbes): Promise<ContainerCheck> =>
  hasPodmanMachine(probes.platform) ? checkMachine(probes) : checkSubuid(probes);

/** Checks that need Podman are left out while it is missing, rather than failing too. */
export async function checkContainerDeps(
  mode: GpuMode,
  probes: DepsProbes = realProbes,
): Promise<ContainerCheck[]> {
  const platform = mode === 'software' ? null : getPlatformCheck(probes.platform);
  // Nothing else can help off Linux.
  if (platform?.status === 'missing') return [platform];
  const podman = await checkPodman(probes);
  const runtime = podman.status === 'ok' ? await checkRuntime(probes) : null;
  const gpu = await checkGpu(mode, probes);
  const disk = podman.status === 'ok' ? await checkDisk(probes) : null;
  return [platform, podman, runtime, gpu, disk].filter(
    (check): check is ContainerCheck => check !== null,
  );
}

// NVIDIA last: on a laptop that has both, the other GPU needs no toolkit and stays awake anyway.
const LINUX_ORDER: readonly GpuMode[] = ['amd', 'intel', 'nvidia'];
// Podman's virtual machine draws on no GPU: WebGL there names SwiftShader (2026-12-29).
const MACHINE_ORDER: readonly GpuMode[] = ['software'];

/** What a first start sets BROWSER_CONTAINER to: how this machine can run the container now, or off,
 *  which runs Brave on the desktop, as on a Linux with no GPU the container knows. */
export async function detectContainerMode(
  probes: DepsProbes = realProbes,
): Promise<BrowserContainerMode> {
  for (const mode of hasPodmanMachine(probes.platform) ? MACHINE_ORDER : LINUX_ORDER) {
    const checks = await checkContainerDeps(mode, probes);
    if (checks.every((check) => check.status === 'ok')) return mode;
  }
  return 'off';
}

/** A mode set in the shell stands, as every setting does, and a settings file is an install already made. */
export const isContainerModePicked = (): boolean =>
  process.env.BROWSER_CONTAINER !== undefined || fs.existsSync(settingsFile);

/** The mode this install runs its browsers in; before its settings exist, the one a first start will pick. */
export async function resolveContainerMode(
  probes: DepsProbes = realProbes,
): Promise<BrowserContainerMode> {
  return isContainerModePicked() ? config.browserContainer : detectContainerMode(probes);
}

// ── The prompt for an AI coding agent ───────────────────────────────────────

const NEEDS: Record<GpuMode, string> = {
  nvidia:
    'The NVIDIA GPU handed to containers through the NVIDIA Container Toolkit, as a CDI device.',
  amd: "The AMD GPU's render node (/dev/dri/renderD*), which the container gets with --device.",
  intel: "The Intel GPU's render node (/dev/dri/renderD*), which the container gets with --device.",
  software: "No GPU. On macOS and Windows, Podman's virtual machine, made and running.",
};

const VERIFY: Record<GpuMode, string> = {
  nvidia:
    'podman run --rm --device nvidia.com/gpu=all docker.io/library/ubuntu nvidia-smi (lists the GPU)',
  amd: 'ls -l /dev/dri/render* (lists an AMD render node)',
  intel: 'ls -l /dev/dri/render* (lists an Intel render node)',
  software: 'podman run --rm docker.io/library/ubuntu true (exits without an error)',
};

const describeCheck = (check: ContainerCheck, i: number): string =>
  `${i + 1}. ${check.title}\nFound: ${check.detail ?? 'nothing'}\nFix:\n${check.fix ?? ''}`;

export function getAgentPrompt(
  mode: GpuMode,
  checks: ContainerCheck[],
  machine: MachineInfo,
): string | null {
  const problems = checks.filter((check) => check.status === 'missing').map(describeCheck);
  if (problems.length === 0) return null;
  return [
    `PostingWatch runs its browsers in a Podman container (BROWSER_CONTAINER=${mode}). Set up this machine so it can.`,
    `It needs:\n- Podman, run by this user without sudo.\n- ${NEEDS[mode]}`,
    `Machine: ${machine.osName}, user ${machine.user}.`,
    `What the check found:\n\n${problems.join('\n\n')}`,
    `When you are done, check with:\n- podman info (answers without sudo)\n- ${VERIFY[mode]}`,
    "Explain each sudo command before you run it. Do not edit PostingWatch's files.",
  ].join('\n\n');
}
