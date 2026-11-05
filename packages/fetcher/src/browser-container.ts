/**
 * The Docker container that runs the sidecar's Brave on a real GPU and shows its X screen in a
 * browser tab through neko (`BROWSER_CONTAINER`). Image at packages/browser-container/.
 */

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import { BROWSER_VIEW_PORT, BROWSER_VIEW_URL } from '@postingwatch/core/browser-view';
import { config, repoRoot } from '@postingwatch/core/config';
import { log } from '@postingwatch/core/debug';
import { AUDIO_EXTENSION_DIR } from './anti-bot/sound.js';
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
const CONTAINER_UID = 1000;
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
  | { mode: RenderNodeMode; renderNode: string; renderGid: number };

export interface BindMount {
  path: string;
  isReadOnly: boolean;
}

export interface ContainerRunOptions {
  gpu: GpuSpec;
  mounts: BindMount[];
  /** IANA name; the host's, since the container shares its egress IP. */
  timeZone: string;
}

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
  const args = ['--use-angle=gl-egl', '--ignore-gpu-blocklist'];
  // nvidia mode mounts no render node.
  if (config.browserContainer === 'nvidia') return args;
  return [...args, `--render-node-override=${CONTAINER_RENDER_NODE}`];
}

function getGpuArgs(gpu: GpuSpec): string[] {
  if (gpu.mode === 'nvidia') return ['--gpus', 'all', '-e', 'NVIDIA_DRIVER_CAPABILITIES=all'];
  // The container user neko must open the render node, so it joins the node's host group.
  return [
    '--device',
    `${gpu.renderNode}:${CONTAINER_RENDER_NODE}`,
    '--group-add',
    String(gpu.renderGid),
  ];
}

// The view is for seeing that a run works and solving a captcha. neko's default, VP8 at 25 fps, cost 0.77
// cores to encode and 0.38 to watch while 9 tabs loaded pages (2026-11-04).
const CAPTURE_FPS = 10;
const CAPTURE_SOURCE = `ximagesrc display-name={display} show-pointer=false use-damage=false ! video/x-raw,framerate=${CAPTURE_FPS}/1`;
const CAPTURE_QUEUE = 'queue max-size-buffers=1 max-size-time=0 max-size-bytes=0 leaky=downstream';
// A keyframe every 3 s, so a viewer who joins mid-run waits at most that long for a picture.
const KEYFRAME_FRAMES = CAPTURE_FPS * 3;
const H264_SINK =
  'h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,profile=constrained-baseline ! appsink name=appsink';

/** What each GPU encodes the screen with: its own H.264 encoder where the image has a driver for one. */
const CAPTURE: Record<GpuSpec['mode'], { codec: 'h264' | 'vp8'; stages: string }> = {
  // VA-API converts and encodes on the render node: neko took 0.05 cores where software VP8 at 25 fps took 0.77.
  amd: {
    codec: 'h264',
    stages: `vapostproc ! video/x-raw(memory:VAMemory),format=NV12 ! ${CAPTURE_QUEUE} ! vah264enc name=encoder rate-control=cbr bitrate=2000 key-int-max=${KEYFRAME_FRAMES} target-usage=7 ! ${H264_SINK}`,
  },
  nvidia: {
    codec: 'h264',
    stages: `videoconvert ! video/x-raw,format=NV12 ! ${CAPTURE_QUEUE} ! nvautogpuh264enc name=encoder preset=p1 tune=ultra-low-latency rate-control=cbr bitrate=2000 gop-size=${KEYFRAME_FRAMES} ! ${H264_SINK}`,
  },
  // The image has no Intel VA driver (intel-media-va-driver), so Intel stays on software VP8 at the low rate.
  intel: {
    codec: 'vp8',
    stages: `videoconvert ! ${CAPTURE_QUEUE} ! vp8enc name=encoder target-bitrate=1996800 cpu-used=4 end-usage=cbr threads=4 deadline=1 undershoot=95 buffer-size=12288 buffer-initial-size=6144 buffer-optimal-size=9216 keyframe-max-dist=${KEYFRAME_FRAMES} min-quantizer=4 max-quantizer=20 ! appsink name=appsink`,
  },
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

// Same path inside as outside: the Node side sends host paths to the sidecar unchanged.
const getMountArg = (mount: BindMount): string =>
  `${mount.path}:${mount.path}${mount.isReadOnly ? ':ro' : ''}`;

export function getContainerRunArgs(opts: ContainerRunOptions): string[] {
  // Flag and value stay on one line, so each odd flag keeps its reason beside it.
  // prettier-ignore
  return [
    '-d', '--name', BROWSER_CONTAINER_NAME,
    // SeleniumBase picks a free debugging port per launch and Brave binds 127.0.0.1 only; host
    // networking makes it the host's port with no mapping, and neko's WebRTC wants it too.
    '--network', 'host',
    // Chromium's 64 MB /dev/shm default crashes tabs.
    '--shm-size', '2g',
    // Docker's default seccomp denies the namespaces Brave's own sandbox needs; this keeps that sandbox on.
    '--security-opt', 'seccomp=unconfined',
    ...getGpuArgs(opts.gpu),
    ...opts.mounts.flatMap((mount) => ['-v', getMountArg(mount)]),
    '-v', UV_CACHE_VOLUME,
    // The image defaults to UTC, and a clock that disagrees with the IP's location is a bot signal.
    '-e', `TZ=${opts.timeZone}`,
    // Only this machine reaches the view, so noauth costs nothing.
    '-e', `NEKO_SERVER_BIND=127.0.0.1:${BROWSER_VIEW_PORT}`,
    // requestAnimationFrame follows the X mode on the GL backend: @30 read 30 fps, a desktop reads 60.
    // 1440x900 is a mode the image adds to neko's xorg.conf (Dockerfile).
    '-e', 'NEKO_DESKTOP_SCREEN=1440x900@60',
    ...getCaptureEnv(opts.gpu.mode),
    '-e', 'NEKO_MEMBER_PROVIDER=noauth',
    '-e', 'NEKO_SESSION_IMPLICIT_HOSTING=true',
    // The image's xorg.conf drops neko's touchscreen, which made the page read maxTouchPoints 10 and
    // no mouse; neko crash-loops on the driver's missing socket unless its input is off too.
    '-e', 'NEKO_DESKTOP_INPUT_ENABLED=false',
    '-e', 'NEKO_WEBRTC_EPR=52000-52100',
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
  if (mode === 'nvidia') return { mode };
  const renderNode = findRenderNode(mode);
  if (!renderNode) {
    const { id, name } = RENDER_NODE_VENDORS[mode];
    throw new Error(
      `BROWSER_CONTAINER=${mode}, but no ${name} render node (/dev/dri/renderD*, vendor ${id}) was found`,
    );
  }
  return { mode, renderNode, renderGid: fs.statSync(renderNode).gid };
}

function getMounts(): BindMount[] {
  const extensionsDir = path.join(config.dataDir, 'extensions');
  return [
    { path: path.dirname(SIDECAR_SCRIPT), isReadOnly: true },
    { path: AUDIO_EXTENSION_DIR, isReadOnly: true },
    ...(fs.existsSync(extensionsDir) ? [{ path: extensionsDir, isReadOnly: true }] : []),
    { path: config.containerProfileRoot, isReadOnly: false },
  ];
}

export function getRunOptions(): ContainerRunOptions {
  return {
    gpu: getGpuSpec(),
    mounts: getMounts(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

const docker = async (args: string[]): Promise<string> => (await run('docker', args)).stdout;

const readOrNull = (args: string[]): Promise<string | null> =>
  docker(args).then(
    (out) => out.trim(),
    () => null,
  );

async function ensureDocker(): Promise<void> {
  try {
    await docker(['version', '--format', '{{.Server.Version}}']);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Docker is needed for BROWSER_CONTAINER, and it is missing or its daemon is unreachable (${reason}). ` +
        'Start Docker, or set BROWSER_CONTAINER to off to run the browsers on the host.',
      { cause: err },
    );
  }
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

function runDockerBuild(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tail: string[] = [];
    const onLine = (line: string) => {
      tail.push(line);
      if (tail.length > BUILD_ERROR_LINES) tail.shift();
      for (const listener of buildListeners) listener(line);
    };
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const input of [child.stdout, child.stderr])
      readline.createInterface({ input }).on('line', onLine);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`docker build exited with code ${code}:\n${tail.join('\n')}`));
    });
  });
}

async function buildImageIfStale(): Promise<ImageBuild> {
  const contextHash = getContextHash(CONTEXT_DIR);
  if (await isImageCurrent(contextHash)) return 'fresh';
  log(`[browser-container] building image ${BROWSER_IMAGE}; this may take a few minutes`);
  await runDockerBuild([
    'build',
    // Pinned rather than left to auto, so the lines the dashboard shows never depend on a TTY.
    '--progress=plain',
    '--label',
    `${CONTEXT_LABEL}=${contextHash}`,
    '-t',
    BROWSER_IMAGE,
    CONTEXT_DIR,
  ]);
  return 'built';
}

/** 'fresh' when the image already matches its build context. One build per process at a time. */
export function buildBrowserImage(onLine: (line: string) => void): Promise<ImageBuild> {
  buildListeners.add(onLine);
  imageBuild ??= buildImageIfStale().finally(() => {
    imageBuild = null;
    buildListeners.clear();
  });
  return imageBuild;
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
  if (state !== null) await docker(['rm', '-f', BROWSER_CONTAINER_NAME]);
  try {
    await docker(['run', '--label', `${SPEC_LABEL}=${spec}`, ...runArgs]);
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

function warnOnForeignUid(): void {
  const uid = process.getuid?.();
  // Off Linux there is no uid to compare, and Docker Desktop maps file ownership itself.
  if (uid === undefined || uid === CONTAINER_UID) return;
  log(
    `[browser-container] the container user is uid ${CONTAINER_UID} and you are uid ${uid}; ` +
      `${config.containerProfileRoot} may not be writable from the container`,
    'warn',
  );
}

async function startBrowserContainer(): Promise<void> {
  await ensureDocker();
  const runArgs = getContainerRunArgs(getRunOptions());
  // Created here so Docker does not create the bind source owned by root.
  fs.mkdirSync(config.containerProfileRoot, { recursive: true });
  const contextHash = getContextHash(CONTEXT_DIR);
  await buildBrowserImage((line) => log(line, 'debug'));
  await ensureContainer(runArgs, contextHash);
  await waitForNeko();
  // Resolved now so the sidecar's first launch does not spend its launch timeout on packages.
  await docker([
    'exec',
    '-u',
    'neko',
    '-w',
    CONTAINER_HOME,
    BROWSER_CONTAINER_NAME,
    'uv',
    'sync',
    '--script',
    SIDECAR_SCRIPT,
  ]);
  warnOnForeignUid();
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
    command: 'docker',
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
      SIDECAR_SCRIPT,
    ],
  };
}

/** The first window any of these pids owns: only Brave's main process has one, not its launcher script. */
async function findWindowOf(pids: string[]): Promise<string | null> {
  for (const pid of pids) {
    const windows = await readOrNull([
      'exec',
      '-u',
      'neko',
      BROWSER_CONTAINER_NAME,
      'xdotool',
      'search',
      // The main process also owns a hidden window, listed first, and activating it does nothing.
      '--onlyvisible',
      '--pid',
      pid,
    ]);
    const window = windows?.split('\n')[0];
    if (window) return window;
  }
  return null;
}

// docker stop's grace before it kills: supervisord ends Brave, which writes its profile out.
const STOP_GRACE_SECONDS = 10;
// Past the grace, so a daemon that stopped answering cannot hold the API's exit.
const STOP_TIMEOUT_MS = 30_000;

/** Stops the container if one runs; none, or no docker at all, is nothing to stop. */
export async function stopBrowserContainer(): Promise<void> {
  try {
    const args = ['stop', '--time', String(STOP_GRACE_SECONDS), BROWSER_CONTAINER_NAME];
    await run('docker', args, { timeout: STOP_TIMEOUT_MS });
    log('[browser-container] stopped the container');
  } catch (err) {
    log(
      `[browser-container] nothing stopped: ${err instanceof Error ? err.message : err}`,
      'debug',
    );
  }
}

export async function raiseContainerWindow(port: number): Promise<void> {
  try {
    // /usr/bin/brave-browser is a script that does not exec, so it matches too, ahead of the browser.
    const pattern = `--remote-debugging-port=${port}( |$)`;
    const pids = await docker(['exec', BROWSER_CONTAINER_NAME, 'pgrep', '-f', '--', pattern]);
    const window = await findWindowOf(pids.split('\n').filter(Boolean));
    if (!window) return;
    await docker([
      'exec',
      '-u',
      'neko',
      BROWSER_CONTAINER_NAME,
      'xdotool',
      'windowactivate',
      window,
    ]);
  } catch (err) {
    log(
      `[browser-container] window raise failed: ${err instanceof Error ? err.message : err}`,
      'warn',
    );
  }
}
