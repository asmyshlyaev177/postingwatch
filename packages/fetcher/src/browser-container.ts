/**
 * The Podman container that runs the sidecar's Brave on a real GPU and shows its X screen in a
 * browser tab through neko (`BROWSER_CONTAINER`). Image at packages/browser-container/.
 */

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { BROWSER_VIEW_PORT, BROWSER_VIEW_URL } from '@postingwatch/core/browser-view';
import { config, repoRoot } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { AUDIO_EXTENSION_DIR } from './anti-bot/sound.js';
import { connectCdp } from './tab.js';
import { SIDECAR_SCRIPT } from './uv.js';

const run = promisify(execFile);

export const BROWSER_CONTAINER_NAME = 'postingwatch-browser';
export const BROWSER_IMAGE = 'postingwatch-browser';
export const CONTAINER_BRAVE_BINARY = '/usr/bin/brave-browser';
export { BROWSER_VIEW_PORT };

const CONTEXT_LABEL = 'postingwatch.context';
const SPEC_LABEL = 'postingwatch.spec';
const UV_CACHE_VOLUME = 'postingwatch-uv-cache:/home/neko/.cache/uv';
const CONTAINER_HOME = '/home/neko';
// Uid 1000 is the image's neko.
const USER_MAPPING = 'keep-id:uid=1000,gid=1000';
const HEALTH_POLL_MS = 500;
const HEALTH_TIMEOUT_MS = 60_000;
const BUILD_ERROR_LINES = 20;

/** GPUs Mesa drives from their render node: RADV and ANV, both in the image's mesa-vulkan-drivers. */
export type RenderNodeMode = 'amd' | 'intel';

// PCI vendor ids as sysfs writes them.
export const RENDER_NODE_VENDORS: Record<RenderNodeMode, { id: string; name: string }> = {
  amd: { id: '0x1002', name: 'AMD' },
  intel: { id: '0x8086', name: 'Intel' },
};

export type GpuSpec =
  | { mode: 'nvidia' }
  | { mode: 'software' }
  | { mode: RenderNodeMode; renderNode: string };

export interface BindMount {
  /** A folder of this machine, or the name of a Podman volume. */
  source: string;
  target: string;
  isReadOnly: boolean;
}

export interface ContainerRunOptions {
  gpu: GpuSpec;
  mounts: BindMount[];
  /** IANA name; the host's, since the container shares its egress IP. */
  timeZone: string;
  /** Whether Podman runs in a virtual machine of its own, as on macOS and Windows. */
  isInMachine: boolean;
}

export const hasPodmanMachine = (platform: NodeJS.Platform = process.platform): boolean =>
  platform !== 'linux';

export function getBrowserViewUrl(): string {
  return BROWSER_VIEW_URL;
}

export function isContainerMode(): boolean {
  return config.browserContainer !== 'off';
}

// One path inside whatever the host numbers its node, so the browser's override is a constant.
const CONTAINER_RENDER_NODE = '/dev/dri/renderD128';

/** ANGLE on GL under the image's VirtualGL gives desktop Chrome's WebGL set and, with the render node named, VA-API decode (CLAUDE.md). */
export function getContainerBrowserArgs(): string[] {
  // Chromium has no WebGL without a GPU unless told to draw it on the CPU, and a page that finds none
  // knows it is no ordinary desktop. SwiftShader over llvmpipe: first page in 2 s, not 8 (2026-12-29).
  if (config.browserContainer === 'software')
    return ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  const args = ['--use-angle=gl-egl', '--ignore-gpu-blocklist'];
  // NVIDIA's EGL dies in the graphics process's sandbox here, and after three crashes a page has no WebGL.
  // Pages keep theirs. No render node to name: nvidia mode mounts none.
  if (config.browserContainer === 'nvidia') return [...args, '--disable-gpu-sandbox'];
  return [...args, `--render-node-override=${CONTAINER_RENDER_NODE}`];
}

function getGpuArgs(gpu: GpuSpec): string[] {
  // The CDI name nvidia-container-toolkit gives every GPU, driver libraries included.
  if (gpu.mode === 'nvidia') return ['--device', 'nvidia.com/gpu=all'];
  if (gpu.mode === 'software') return [];
  return ['--device', `${gpu.renderNode}:${CONTAINER_RENDER_NODE}`];
}

// The view is for seeing that a run works and solving a captcha. neko's default, VP8 at 25 fps, cost 0.77
// cores to encode and 0.38 to watch while 9 tabs loaded pages (2026-11-04).
const CAPTURE_FPS = 10;
const CAPTURE_SOURCE = `ximagesrc display-name={display} show-pointer=false use-damage=false ! video/x-raw,framerate=${CAPTURE_FPS}/1`;
const CAPTURE_QUEUE = 'queue max-size-buffers=1 max-size-time=0 max-size-bytes=0 leaky=downstream';
// A keyframe every 3 s, so a viewer who joins mid-run waits at most that long for a picture.
const KEYFRAME_FRAMES = CAPTURE_FPS * 3;
interface Capture {
  codec: 'h264' | 'vp8';
  stages: string;
}

const H264_SINK =
  'h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,profile=constrained-baseline ! appsink name=appsink';

/** VP8 on the CPU, at the low rate. */
const SOFTWARE_CAPTURE: Capture = {
  codec: 'vp8',
  stages: `videoconvert ! ${CAPTURE_QUEUE} ! vp8enc name=encoder target-bitrate=1996800 cpu-used=4 end-usage=cbr threads=4 deadline=1 undershoot=95 buffer-size=12288 buffer-initial-size=6144 buffer-optimal-size=9216 keyframe-max-dist=${KEYFRAME_FRAMES} min-quantizer=4 max-quantizer=20 ! appsink name=appsink`,
};

/** What each GPU encodes the screen with: its own H.264 encoder where the image has a driver for one. */
const CAPTURE: Record<GpuSpec['mode'], Capture> = {
  // VA-API converts and encodes on the render node: neko took 0.05 cores where software VP8 at 25 fps took 0.77.
  amd: {
    codec: 'h264',
    stages: `vapostproc ! video/x-raw(memory:VAMemory),format=NV12 ! ${CAPTURE_QUEUE} ! vah264enc name=encoder rate-control=cbr bitrate=2000 key-int-max=${KEYFRAME_FRAMES} target-usage=7 ! ${H264_SINK}`,
  },
  nvidia: {
    codec: 'h264',
    stages: `videoconvert ! video/x-raw,format=NV12 ! ${CAPTURE_QUEUE} ! nvautogpuh264enc name=encoder preset=p1 tune=ultra-low-latency rate-control=cbr bitrate=2000 gop-size=${KEYFRAME_FRAMES} ! ${H264_SINK}`,
  },
  // The image has no Intel VA driver (intel-media-va-driver).
  intel: SOFTWARE_CAPTURE,
  software: SOFTWARE_CAPTURE,
};

function getCaptureEnv(mode: GpuSpec['mode']): string[] {
  const { codec, stages } = CAPTURE[mode];
  return [
    '-e',
    `NEKO_CAPTURE_VIDEO_CODEC=${codec}`,
    '-e',
    `NEKO_CAPTURE_VIDEO_PIPELINE=${CAPTURE_SOURCE} ! ${stages}`,
  ];
}

const getMountArg = (mount: BindMount): string =>
  `${mount.source}:${mount.target}${mount.isReadOnly ? ':ro' : ''}`;

// Podman's virtual machine forwards only published ports, and of WSL's only the TCP ones, so neko's video
// takes one TCP port there and the sidecar relays each browser's debugging port through the last range.
const VIDEO_TCP_PORT = 52000;
const RELAY_PORTS = '1360-1369';
const publish = (ports: number | string): string[] => ['-p', `127.0.0.1:${ports}:${ports}`];

function getNetworkArgs(isInMachine: boolean): string[] {
  if (isInMachine) {
    return [
      // Brave's lock on a profile names the host it was taken on, and one left by a killed container under
      // another name reads as a browser on another computer, which Brave will not take over.
      '--hostname',
      BROWSER_CONTAINER_NAME,
      ...[BROWSER_VIEW_PORT, VIDEO_TCP_PORT, RELAY_PORTS].flatMap(publish),
      '-e',
      `NEKO_SERVER_BIND=0.0.0.0:${BROWSER_VIEW_PORT}`,
      '-e',
      `NEKO_WEBRTC_TCPMUX=${VIDEO_TCP_PORT}`,
      '-e',
      `POSTINGWATCH_RELAY_PORTS=${RELAY_PORTS}`,
    ];
  }
  return [
    // SeleniumBase picks a free debugging port per launch and Brave binds 127.0.0.1 only; host
    // networking makes it the host's port with no mapping, and neko's WebRTC wants it too.
    '--network',
    'host',
    // Only this machine reaches the view, so noauth costs nothing.
    '-e',
    `NEKO_SERVER_BIND=127.0.0.1:${BROWSER_VIEW_PORT}`,
    '-e',
    'NEKO_WEBRTC_EPR=52000-52100',
  ];
}

/** neko inside is this user outside, whatever their uid, so the profiles stay theirs and the render node
 *  opens on their access. In a machine no file of theirs is written, and the mapping costs a copy. */
const getUserArgs = (isInMachine: boolean): string[] =>
  isInMachine ? [] : ['--userns', USER_MAPPING];

export function getContainerRunArgs(opts: ContainerRunOptions): string[] {
  // Flag and value stay on one line, so each odd flag keeps its reason beside it.
  // prettier-ignore
  return [
    '-d', '--name', BROWSER_CONTAINER_NAME,
    ...getNetworkArgs(opts.isInMachine),
    // Chromium's 64 MB /dev/shm default crashes tabs.
    '--shm-size', '2g',
    // Podman's default seccomp denies the namespaces Brave's own sandbox needs; this keeps that sandbox on.
    '--security-opt', 'seccomp=unconfined',
    // Fedora's SELinux denies a container the home folders mounted below.
    '--security-opt', 'label=disable',
    ...getUserArgs(opts.isInMachine),
    // supervisord's, which drops to neko itself; rootless Podman makes it no real root outside.
    '--user', 'root',
    ...getGpuArgs(opts.gpu),
    ...opts.mounts.flatMap((mount) => ['-v', getMountArg(mount)]),
    '-v', UV_CACHE_VOLUME,
    // The image defaults to UTC, and a clock that disagrees with the IP's location is a bot signal.
    '-e', `TZ=${opts.timeZone}`,
    // requestAnimationFrame follows the X mode on the GL backend: @30 read 30 fps, a desktop reads 60.
    // 1440x900 is a mode the image adds to neko's xorg.conf (Dockerfile).
    '-e', 'NEKO_DESKTOP_SCREEN=1440x900@60',
    ...getCaptureEnv(opts.gpu.mode),
    '-e', 'NEKO_MEMBER_PROVIDER=noauth',
    '-e', 'NEKO_SESSION_IMPLICIT_HOSTING=true',
    // The image's xorg.conf drops neko's touchscreen, which made the page read maxTouchPoints 10 and
    // no mouse; neko crash-loops on the driver's missing socket unless its input is off too.
    '-e', 'NEKO_DESKTOP_INPUT_ENABLED=false',
    // No ICE lite: the stream never connected under it, to the tab or to headless Chromium (2026-10-21).
    '-e', 'NEKO_WEBRTC_NAT1TO1=127.0.0.1',
    BROWSER_IMAGE,
  ];
}

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

export function getRunSpec(runArgs: string[]): string {
  return sha256(runArgs.join('\0'));
}

/** sha256 over sorted relative paths and contents, so any edit to the build context rebuilds. */
export function getContextHash(contextDir: string): string {
  const files = fs
    .readdirSync(contextDir, { recursive: true, encoding: 'utf8' })
    .filter((rel) => fs.statSync(path.join(contextDir, rel)).isFile())
    .sort();
  const hash = createHash('sha256');
  for (const rel of files)
    hash
      .update(`${rel}\0`)
      .update(fs.readFileSync(path.join(contextDir, rel)))
      .update('\0');
  return hash.digest('hex');
}

const readVendor = (sysfsRoot: string, node: string): string | null => {
  try {
    return fs.readFileSync(path.join(sysfsRoot, node, 'device', 'vendor'), 'utf8').trim();
  } catch {
    return null;
  }
};

const listRenderNodes = (sysfsRoot: string): string[] => {
  try {
    return fs
      .readdirSync(sysfsRoot)
      .filter((name) => name.startsWith('renderD'))
      .sort();
  } catch {
    return [];
  }
};

/** Every render node with the vendor id sysfs gives it, null where it gives none. */
export function listRenderNodeVendors(
  sysfsRoot = '/sys/class/drm',
): { node: string; vendor: string | null }[] {
  return listRenderNodes(sysfsRoot).map((node) => ({ node, vendor: readVendor(sysfsRoot, node) }));
}

export function findRenderNode(mode: RenderNodeMode, sysfsRoot = '/sys/class/drm'): string | null {
  const vendorId = RENDER_NODE_VENDORS[mode].id;
  const node = listRenderNodes(sysfsRoot).find((name) => readVendor(sysfsRoot, name) === vendorId);
  return node ? `/dev/dri/${node}` : null;
}

function getGpuSpec(): GpuSpec {
  const mode = config.browserContainer;
  if (mode === 'off')
    throw new Error('BROWSER_CONTAINER is off, so there is no container to start');
  if (mode === 'nvidia' || mode === 'software') return { mode };
  const renderNode = findRenderNode(mode);
  if (!renderNode) {
    const { id, name } = RENDER_NODE_VENDORS[mode];
    throw new Error(
      `BROWSER_CONTAINER=${mode}, but no ${name} render node (/dev/dri/renderD*, vendor ${id}) was found`,
    );
  }
  return { mode, renderNode };
}

const CONTAINER_ROOT = '/postingwatch';
// A browser profile is SQLite and LevelDB files, whose locks and speed the machine's shared folders do
// not keep, so there it lives in the machine; on Linux it stays a folder beside the others.
const PROFILE_VOLUME = 'postingwatch-profiles';

/** The folders the container reads, each at one path inside whatever its path is here: C:\ is none. */
function getFolders(): Record<string, string> {
  return {
    [path.dirname(SIDECAR_SCRIPT)]: `${CONTAINER_ROOT}/browser-sidecar`,
    [AUDIO_EXTENSION_DIR]: `${CONTAINER_ROOT}/audio-extension`,
    [path.join(config.dataDir, 'extensions')]: `${CONTAINER_ROOT}/extensions`,
    [config.containerProfileRoot]: `${CONTAINER_ROOT}/profiles`,
  };
}

/** Where a file of this machine is inside the container. */
export function toContainerPath(hostPath: string): string {
  for (const [folder, target] of Object.entries(getFolders())) {
    const rel = path.relative(folder, hostPath);
    if (!rel.startsWith('..') && !path.isAbsolute(rel))
      return path.posix.join(target, ...rel.split(path.sep));
  }
  throw new Error(`${hostPath} is in no folder the browser container mounts`);
}

function getMounts(isInMachine: boolean): BindMount[] {
  return Object.entries(getFolders())
    .map(([source, target]) => {
      const isProfiles = source === config.containerProfileRoot;
      return {
        source: isProfiles && isInMachine ? PROFILE_VOLUME : source,
        target,
        isReadOnly: !isProfiles,
      };
    })
    .filter(({ source, isReadOnly }) => !isReadOnly || fs.existsSync(source));
}

export function getRunOptions(isInMachine = hasPodmanMachine()): ContainerRunOptions {
  return {
    gpu: getGpuSpec(),
    mounts: getMounts(isInMachine),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    isInMachine,
  };
}

const podman = async (args: string[]): Promise<string> => (await run('podman', args)).stdout;

const readOrNull = (args: string[]): Promise<string | null> =>
  podman(args).then(
    (out) => out.trim(),
    () => null,
  );

async function ensurePodman(): Promise<void> {
  try {
    await podman(['--version']);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Podman is needed for BROWSER_CONTAINER, and it does not run (${reason}). ` +
        'Install Podman, or set BROWSER_CONTAINER to off to run the browsers on the host.',
      { cause: err },
    );
  }
}

// A Mac's machine gets 2 GB unless told, which a browser with ten tabs fills; WSL ignores the flag and
// lends half the memory by itself.
const MACHINE_MEMORY_MB = 6144;

function getMachineInitArgs(): string[] {
  const args = ['machine', 'init'];
  if (process.platform !== 'darwin') return args;
  const halfOfMemoryMb = Math.floor(os.totalmem() / 2 ** 21);
  return [...args, '--memory', String(Math.min(MACHINE_MEMORY_MB, halfOfMemoryMb))];
}

const isPodmanAnswering = async (): Promise<boolean> =>
  (await readOrNull(['info', '--format', '{{.Version.Version}}'])) !== null;

/** Makes the Linux virtual machine Podman runs containers in on macOS and Windows, where there is none. */
export async function createPodmanMachine(): Promise<void> {
  const hasPodman = (await readOrNull(['--version'])) !== null;
  if (!hasPodman || (await isPodmanAnswering())) return;
  if ((await readOrNull(['machine', 'inspect'])) !== null) return;
  log('[browser-container] making the virtual machine Podman runs in; it downloads up to 1 GB');
  await runPodmanInTerminal(getMachineInitArgs());
}

/** Starts that machine, which is off after each restart of the computer. */
export async function startPodmanMachine(): Promise<void> {
  if (await isPodmanAnswering()) return;
  log('[browser-container] starting the virtual machine Podman runs in');
  await podman(['machine', 'start']);
}

const CONTEXT_DIR = path.join(repoRoot, 'packages', 'browser-container');

export async function isImageCurrent(contextHash = getContextHash(CONTEXT_DIR)): Promise<boolean> {
  const label = await readOrNull([
    'image',
    'inspect',
    '--format',
    `{{index .Config.Labels "${CONTEXT_LABEL}"}}`,
    BROWSER_IMAGE,
  ]);
  return label === contextHash;
}

export type ImageBuild = 'fresh' | 'built';

let imageBuild: Promise<ImageBuild> | null = null;
// Every caller sharing the build in flight hears its lines, not only the one that started it.
const buildListeners = new Set<(line: string) => void>();

function runPodmanBuild(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tail: string[] = [];
    const onLine = (line: string) => {
      tail.push(line);
      if (tail.length > BUILD_ERROR_LINES) tail.shift();
      for (const listener of buildListeners) listener(line);
    };
    const child = spawn('podman', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const input of [child.stdout, child.stderr])
      readline.createInterface({ input }).on('line', onLine);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`podman build exited with code ${code}:\n${tail.join('\n')}`));
    });
  });
}

/** Podman draws its download's progress only on a terminal, and piped it is silent for minutes. */
function runPodmanInTerminal(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('podman', args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`podman ${args[0]} exited with code ${code}`));
    });
  });
}

/** neko's NVIDIA base, the Dockerfile's own choice, exists for amd64 alone; Apple silicon takes the plain one. */
async function getBaseArgs(): Promise<string[]> {
  const arch = await readOrNull(['info', '--format', '{{.Host.Arch}}']);
  return arch === 'arm64' ? ['--build-arg', 'BASE=base'] : [];
}

async function buildImageIfStale(runBuild: typeof runPodmanBuild): Promise<ImageBuild> {
  const contextHash = getContextHash(CONTEXT_DIR);
  if (await isImageCurrent(contextHash)) return 'fresh';
  log(`[browser-container] building image ${BROWSER_IMAGE}; this may take a few minutes`);
  await runBuild([
    'build',
    '--label',
    `${CONTEXT_LABEL}=${contextHash}`,
    ...(await getBaseArgs()),
    '-t',
    BROWSER_IMAGE,
    CONTEXT_DIR,
  ]);
  // The first container under this mapping copies every file of the image to its new owner: 88 s and
  // 4 GB (2026-12-29). Spent here, it is part of a build someone expects to wait for.
  await podman([
    'run',
    '--rm',
    ...getUserArgs(hasPodmanMachine()),
    '--entrypoint',
    'true',
    BROWSER_IMAGE,
  ]);
  return 'built';
}

/** 'fresh' when the image already matches its build context. One build per process at a time. */
export function buildBrowserImage(onLine: (line: string) => void): Promise<ImageBuild> {
  buildListeners.add(onLine);
  imageBuild ??= buildImageIfStale(runPodmanBuild).finally(() => {
    imageBuild = null;
    buildListeners.clear();
  });
  return imageBuild;
}

/** The same build for the installer, which has a terminal and no other caller to share it with. */
export async function buildBrowserImageInTerminal(): Promise<ImageBuild> {
  if (hasPodmanMachine()) await startPodmanMachine();
  return buildImageIfStale(runPodmanInTerminal);
}

// The image has the same name, so an untyped inspect could answer for it.
const readContainerState = (): Promise<string | null> =>
  readOrNull([
    'inspect',
    '--type',
    'container',
    '--format',
    `{{.State.Running}} {{index .Config.Labels "${SPEC_LABEL}"}}`,
    BROWSER_CONTAINER_NAME,
  ]);

async function ensureContainer(runArgs: string[], contextHash: string): Promise<void> {
  // The image's hash too: a container kept over a rebuild would still run the old image.
  const spec = getRunSpec([...runArgs, contextHash]);
  const state = await readContainerState();
  if (state === `true ${spec}`) return;
  // Only one found here is removed: one that appeared since may be another process's, just started.
  if (state !== null) await podman(['rm', '-f', BROWSER_CONTAINER_NAME]);
  try {
    await podman(['run', '--label', `${SPEC_LABEL}=${spec}`, ...runArgs]);
  } catch (err) {
    // `pnpm start --open` and the fetch it starts can both find none and race to run it.
    if ((await readContainerState()) !== `true ${spec}`) throw err;
  }
}

const isHealthy = (): Promise<boolean> =>
  fetch(`http://127.0.0.1:${BROWSER_VIEW_PORT}/health`, { signal: AbortSignal.timeout(2000) }).then(
    (res) => res.ok,
    () => false,
  );

async function waitForNeko(): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isHealthy()) return;
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
  }
  throw new Error(
    `neko in ${BROWSER_CONTAINER_NAME} did not answer /health within ${HEALTH_TIMEOUT_MS / 1000} s`,
  );
}

async function startBrowserContainer(): Promise<void> {
  await ensurePodman();
  if (hasPodmanMachine()) await startPodmanMachine();
  const runArgs = getContainerRunArgs(getRunOptions());
  // Podman refuses to mount a folder that does not exist.
  fs.mkdirSync(config.containerProfileRoot, { recursive: true });
  const contextHash = getContextHash(CONTEXT_DIR);
  await buildBrowserImage((line) => log(line, 'debug'));
  await ensureContainer(runArgs, contextHash);
  await waitForNeko();
  // Resolved now so the sidecar's first launch does not spend its launch timeout on packages.
  await podman([
    'exec',
    '-u',
    'neko',
    '-w',
    CONTAINER_HOME,
    BROWSER_CONTAINER_NAME,
    'uv',
    'sync',
    '--script',
    toContainerPath(SIDECAR_SCRIPT),
  ]);
}

let pending: Promise<void> | null = null;
let hasStarted = false;

/** Parallel callers share one start; after one succeeded, a call probes neko and starts again only if it is down. */
export async function ensureBrowserContainer(): Promise<void> {
  // The first start always runs whole: a container left by another process may predate the image.
  if (!pending && hasStarted && (await isHealthy())) return;
  pending ??= startBrowserContainer().finally(() => {
    pending = null;
  });
  await pending;
  hasStarted = true;
}

/** No owner pid: the container cannot see host pids, and the sidecar would exit at once. Stdin EOF ends it instead. */
export function getSidecarSpawn(): { command: string; args: string[] } {
  return {
    command: 'podman',
    args: [
      'exec',
      '-i',
      '-u',
      'neko',
      '-w',
      CONTAINER_HOME,
      BROWSER_CONTAINER_NAME,
      'uv',
      'run',
      '--script',
      toContainerPath(SIDECAR_SCRIPT),
    ],
  };
}

// podman stop's grace before it kills: supervisord ends Brave, which writes its profile out.
const STOP_GRACE_SECONDS = 10;
// Past the grace, so a stop that hangs cannot hold the API's exit.
const STOP_TIMEOUT_MS = 30_000;

/** Stops the container if one runs; none, or no podman at all, is nothing to stop. */
export async function stopBrowserContainer(): Promise<void> {
  try {
    const args = ['stop', '--time', String(STOP_GRACE_SECONDS), BROWSER_CONTAINER_NAME];
    await run('podman', args, { timeout: STOP_TIMEOUT_MS });
    log('[browser-container] stopped the container');
  } catch (err) {
    log(
      `[browser-container] nothing stopped: ${err instanceof Error ? err.message : err}`,
      'debug',
    );
  }
}

/** Asked of the browser: its port outside is not the one on its command line where the sidecar relays it. */
async function readBrowserPid(port: number): Promise<number | undefined> {
  const browser = await connectCdp({ host: '127.0.0.1', port });
  try {
    const { processInfo } = await browser.SystemInfo.getProcessInfo();
    return processInfo.find(({ type }) => type === 'browser')?.id;
  } finally {
    await browser.close().catch(() => {});
  }
}

export async function raiseContainerWindow(port: number): Promise<void> {
  const xdotool = (...args: string[]) =>
    podman(['exec', '-u', 'neko', BROWSER_CONTAINER_NAME, 'xdotool', ...args]);
  try {
    const pid = await readBrowserPid(port);
    if (!pid) return;
    // The browser also owns a hidden window, listed first, and activating it does nothing.
    const windows = await xdotool('search', '--onlyvisible', '--pid', String(pid));
    const window = windows.split('\n')[0];
    if (window) await xdotool('windowactivate', window);
  } catch (err) {
    log(
      `[browser-container] window raise failed: ${err instanceof Error ? err.message : err}`,
      'warn',
    );
  }
}
