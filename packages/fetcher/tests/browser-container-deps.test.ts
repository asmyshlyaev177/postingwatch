import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterAll, afterEach } from 'vitest';
import type { ContainerCheck } from '@postingwatch/api/contract';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'container-deps-'));

// Hoisted with the mock below, which is read before any line here runs.
const settingsFile = vi.hoisted(
  () => `${process.env.TMPDIR ?? '/tmp'}/container-deps-${process.pid}.jsonc`,
);
vi.mock('@postingwatch/core/config', () => ({
  config: { browserContainer: 'nvidia', dataDir: '' },
  repoRoot: '/repo',
  settingsFile,
}));
vi.mock('@postingwatch/core/debug', () => ({ log: vi.fn() }));
vi.mock('#src/uv.js', () => ({ SIDECAR_SCRIPT: '/repo/packages/browser-sidecar/sidecar.py' }));
vi.mock('#src/anti-bot/sound.js', () => ({ AUDIO_EXTENSION_DIR: '/repo/audio-extension' }));

import {
  checkContainerDeps,
  detectContainerMode,
  getAgentPrompt,
  resolveContainerMode,
} from '#src/browser-container-deps.js';
import type { CommandResult, DepsProbes } from '#src/browser-container-deps.js';

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });
const failed = (stderr: string): CommandResult => ({ code: 1, stdout: '', stderr });
const NOT_FOUND: CommandResult = { code: null, stdout: '', stderr: 'spawn podman ENOENT' };

// `nvidia-ctk cdi list` as this machine printed it on 2026-12-29, its UUID replaced.
const CDI_LIST = 'nvidia.com/gpu=0\nnvidia.com/gpu=GPU-1234\nnvidia.com/gpu=all\n';
const UID_MAP = '{{len .Host.IDMappings.UIDMap}}';
const GRAPH_ROOT = '{{.Store.GraphRoot}}';

/** Answers keyed by the command and its arguments. */
type Answers = Record<string, CommandResult>;

const HEALTHY: Answers = {
  'podman --version': ok('podman version 6.2.1\n'),
  [`podman info --format ${UID_MAP}`]: ok('2\n'),
  [`podman info --format ${GRAPH_ROOT}`]: ok('/home/alex/.local/share/containers/storage\n'),
  'nvidia-smi -L': ok('GPU 0: NVIDIA GeForce RTX 4050 Laptop GPU (UUID: GPU-1234)\n'),
  'nvidia-ctk cdi list': ok(CDI_LIST),
};

const addNode = (root: string, name: string, vendor: string) => {
  fs.mkdirSync(path.join(root, name, 'device'), { recursive: true });
  fs.writeFileSync(path.join(root, name, 'device', 'vendor'), `${vendor}\n`);
};

const makeSysfs = (nodes: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(tmp, 'drm-'));
  for (const [name, vendor] of Object.entries(nodes)) addNode(root, name, vendor);
  return root;
};

const GB = 1e9;

function makeProbes(over: Partial<DepsProbes> & { answers?: Answers } = {}): DepsProbes {
  const answers = { ...HEALTHY, ...over.answers };
  return {
    platform: 'linux',
    readOsRelease: () => 'NAME="Omarchy"\nPRETTY_NAME="Omarchy"\nID=omarchy\nID_LIKE=arch\n',
    runCommand: async (cmd, args) => answers[[cmd, ...args].join(' ')] ?? NOT_FOUND,
    sysfsRoot: makeSysfs({ renderD128: '0x10de' }),
    getFreeBytes: async () => 50 * GB,
    user: 'alex',
    isImageBuilt: async () => false,
    startMachine: async () => {},
    home: '/Users/alex',
    ...over,
  };
}

const byId = (checks: ContainerCheck[], id: ContainerCheck['id']) =>
  checks.find((c) => c.id === id);
const ids = (checks: ContainerCheck[]) => checks.map((c) => c.id);

describe('checkContainerDeps', () => {
  it('passes every check on a set-up NVIDIA machine, in order', async () => {
    const checks = await checkContainerDeps('nvidia', makeProbes());
    expect(ids(checks)).toEqual(['platform', 'podman', 'subuid', 'gpu', 'disk']);
    expect(checks.every((c) => c.status === 'ok' && c.fix === null)).toBe(true);
  });

  it('a GPU off Linux is missing, saying to pick the container without one', async () => {
    const checks = await checkContainerDeps('nvidia', makeProbes({ platform: 'darwin' }));
    const platform = byId(checks, 'platform');
    expect(platform?.status).toBe('missing');
    expect(platform?.detail).toContain('darwin');
    expect(platform?.fix).toMatch(/Linux/);
    expect(platform?.fix).toMatch(/without a GPU/);
  });

  describe('on macOS and Windows, where Podman runs in a virtual machine', () => {
    it.each(['darwin', 'win32'] as const)('passes every check on a set-up %s', async (platform) => {
      const checks = await checkContainerDeps('software', makeProbes({ platform }));
      expect(ids(checks)).toEqual(['podman', 'machine', 'disk']);
      expect(checks.every((c) => c.status === 'ok')).toBe(true);
    });

    it('a machine that does not start is missing, with the reason and the commands', async () => {
      const startMachine = () => Promise.reject(new Error('no virtualization'));
      const probes = makeProbes({ platform: 'win32', startMachine });
      const machine = byId(await checkContainerDeps('software', probes), 'machine');
      expect(machine?.status).toBe('missing');
      expect(machine?.detail).toBe('no virtualization');
      expect(machine?.fix).toContain('podman machine init\npodman machine start');
    });

    // The path Podman names is inside the machine, whose disk is a file under the user's folder.
    it("measures the room on this computer's disk, not the machine's", async () => {
      const measured: string[] = [];
      const getFreeBytes = async (dir: string) => (measured.push(dir), 2 * GB);
      const probes = makeProbes({ platform: 'darwin', getFreeBytes });
      const disk = byId(await checkContainerDeps('software', probes), 'disk');
      expect(disk?.status).toBe('missing');
      expect(measured).toEqual(['/Users/alex']);
    });
  });

  it('without a GPU on Linux needs none and no driver', async () => {
    const probes = makeProbes({ sysfsRoot: makeSysfs({}) });
    const checks = await checkContainerDeps('software', probes);
    expect(ids(checks)).toEqual(['podman', 'subuid', 'disk']);
    expect(checks.every((c) => c.status === 'ok')).toBe(true);
  });

  it.each([
    ['arch', 'ID=omarchy\nID_LIKE=arch\n', 'sudo pacman -S podman'],
    ['debian', 'ID=ubuntu\nID_LIKE=debian\n', 'sudo apt install podman'],
    ['fedora', 'ID=fedora\n', 'sudo dnf install podman'],
    ['another distro', 'ID=gentoo\n', 'https://podman.io/docs/installation'],
  ])('podman missing on %s names its install command', async (_name, osRelease, command) => {
    const probes = makeProbes({
      readOsRelease: () => osRelease,
      answers: { 'podman --version': NOT_FOUND },
    });
    const podman = byId(await checkContainerDeps('nvidia', probes), 'podman');
    expect(podman?.status).toBe('missing');
    expect(podman?.detail).toBeTruthy();
    expect(podman?.fix).toContain(command);
  });

  // keep-id takes a uid from 4.3 on; Ubuntu 22.04 and Mint 21 ship 3.4.
  it.each([
    ['3.4.4', 'missing'],
    ['4.2.0', 'missing'],
    ['4.3.1', 'ok'],
    ['4.9.3', 'ok'],
    ['10.0.0', 'ok'],
  ])('podman %s is %s', async (version, status) => {
    const probes = makeProbes({
      answers: { 'podman --version': ok(`podman version ${version}\n`) },
    });
    const podman = byId(await checkContainerDeps('nvidia', probes), 'podman');
    expect(podman?.status).toBe(status);
    expect(podman?.detail).toContain(version);
  });

  it('a user with no range of container ids gets the commands that add one', async () => {
    const probes = makeProbes({ answers: { [`podman info --format ${UID_MAP}`]: ok('1\n') } });
    const subuid = byId(await checkContainerDeps('nvidia', probes), 'subuid');
    expect(subuid?.status).toBe('missing');
    expect(subuid?.fix).toContain('sudo usermod --add-subuids');
    expect(subuid?.fix).toContain('podman system migrate');
  });

  it('a podman that answers with an error is missing, with its own line as detail', async () => {
    const broken = failed('Error: could not get runtime: boom\n');
    const probes = makeProbes({ answers: { [`podman info --format ${UID_MAP}`]: broken } });
    const subuid = byId(await checkContainerDeps('nvidia', probes), 'subuid');
    expect(subuid?.status).toBe('missing');
    expect(subuid?.detail).toBe('Error: could not get runtime: boom');
  });

  it('with no podman, leaves out what only podman can say, and still checks the GPU', async () => {
    const probes = makeProbes({ answers: { 'podman --version': NOT_FOUND } });
    const checks = await checkContainerDeps('nvidia', probes);
    expect(ids(checks)).toEqual(['platform', 'podman', 'gpu']);
    expect(byId(checks, 'gpu')?.detail).toContain('RTX 4050');
  });

  it.each([
    ['no toolkit', NOT_FOUND],
    ['a toolkit that describes no GPU yet', ok('')],
  ])('nvidia with %s is missing, with the steps for it', async (_name, list) => {
    const probes = makeProbes({ answers: { 'nvidia-ctk cdi list': list } });
    const gpu = byId(await checkContainerDeps('nvidia', probes), 'gpu');
    expect(gpu?.status).toBe('missing');
    expect(gpu?.fix).toContain('sudo pacman -S nvidia-container-toolkit');
    expect(gpu?.fix).toContain('sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml');
  });

  it('nvidia without the toolkit on Debian points at NVIDIA’s guide', async () => {
    const probes = makeProbes({
      readOsRelease: () => 'ID=debian\n',
      answers: { 'nvidia-ctk cdi list': NOT_FOUND },
    });
    const gpu = byId(await checkContainerDeps('nvidia', probes), 'gpu');
    expect(gpu?.fix).toContain(
      'https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html',
    );
  });

  it('nvidia without a working nvidia-smi is missing the driver', async () => {
    const probes = makeProbes({ answers: { 'nvidia-smi -L': NOT_FOUND } });
    const gpu = byId(await checkContainerDeps('nvidia', probes), 'gpu');
    expect(gpu?.status).toBe('missing');
    expect(gpu?.detail).toMatch(/nvidia-smi/);
    expect(gpu?.fix).toMatch(/NVIDIA driver/);
  });

  it('amd with only an NVIDIA node is missing, naming what was found', async () => {
    const probes = makeProbes({ sysfsRoot: makeSysfs({ renderD128: '0x10de' }) });
    const gpu = byId(await checkContainerDeps('amd', probes), 'gpu');
    expect(gpu?.status).toBe('missing');
    expect(gpu?.detail).toContain('renderD128');
    expect(gpu?.detail).toContain('NVIDIA');
    expect(gpu?.fix).toContain('Settings, Main, Browser');
  });

  it('intel with an Intel node is ok and names the node', async () => {
    const probes = makeProbes({
      sysfsRoot: makeSysfs({ renderD128: '0x10de', renderD129: '0x8086' }),
    });
    const gpu = byId(await checkContainerDeps('intel', probes), 'gpu');
    expect(gpu?.status).toBe('ok');
    expect(gpu?.detail).toContain('/dev/dri/renderD129');
  });

  it('amd needs no nvidia-smi and no toolkit', async () => {
    const probes = makeProbes({
      sysfsRoot: makeSysfs({ renderD128: '0x1002' }),
      answers: { 'nvidia-smi -L': NOT_FOUND, 'nvidia-ctk cdi list': NOT_FOUND },
    });
    expect(byId(await checkContainerDeps('amd', probes), 'gpu')?.status).toBe('ok');
  });

  it('under 10 GB free where Podman keeps images is missing, with the GB found', async () => {
    const probes = makeProbes({ getFreeBytes: async () => 9.2 * GB });
    const disk = byId(await checkContainerDeps('nvidia', probes), 'disk');
    expect(disk?.status).toBe('missing');
    expect(disk?.detail).toContain('9.2 GB');
    expect(disk?.detail).toContain('/home/alex/.local/share/containers/storage');
    expect(disk?.fix).toBeTruthy();
  });

  it('checks no disk once the image is built', async () => {
    const probes = makeProbes({ getFreeBytes: async () => 1 * GB, isImageBuilt: async () => true });
    expect(byId(await checkContainerDeps('nvidia', probes), 'disk')).toBeUndefined();
  });

  it('an image folder it cannot read is ok, marked not checked', async () => {
    const probes = makeProbes({
      answers: { [`podman info --format ${GRAPH_ROOT}`]: failed('boom') },
    });
    const disk = byId(await checkContainerDeps('nvidia', probes), 'disk');
    expect(disk?.status).toBe('ok');
    expect(disk?.detail).toBe('not checked');
  });
});

describe('the default a first start picks', () => {
  const NO_NVIDIA = { 'nvidia-smi -L': NOT_FOUND, 'nvidia-ctk cdi list': NOT_FOUND };

  it.each([
    ['an AMD GPU', { renderD128: '0x1002' }, 'amd'],
    ['an Intel GPU', { renderD128: '0x8086' }, 'intel'],
    ['an Intel GPU beside an AMD card', { renderD128: '0x8086', renderD129: '0x1002' }, 'amd'],
    // A virtual machine's GPU, which no mode drives.
    ['a virtio GPU', { renderD128: '0x1af4' }, 'off'],
    ['no GPU', {}, 'off'],
  ])('%s', async (_name, nodes, mode) => {
    const probes = makeProbes({ sysfsRoot: makeSysfs(nodes), answers: NO_NVIDIA });
    expect(await detectContainerMode(probes)).toBe(mode);
  });

  it('takes NVIDIA only when no other GPU is there, since it needs the toolkit', async () => {
    const both = makeSysfs({ renderD128: '0x10de', renderD129: '0x8086' });
    expect(await detectContainerMode(makeProbes({ sysfsRoot: both }))).toBe('intel');
    expect(await detectContainerMode(makeProbes())).toBe('nvidia');
  });

  it.each([
    ['no podman', { answers: { 'podman --version': NOT_FOUND } }],
    ['a podman too old', { answers: { 'podman --version': ok('podman version 3.4.4\n') } }],
    ['no range of container ids', { answers: { [`podman info --format ${UID_MAP}`]: ok('1\n') } }],
    ['no room for the image', { getFreeBytes: async () => 2 * GB }],
  ])('is the desktop with %s, whatever the GPU', async (_name, over) => {
    const probes = makeProbes({ sysfsRoot: makeSysfs({ renderD128: '0x1002' }), ...over });
    expect(await detectContainerMode(probes)).toBe('off');
  });
});

describe.each(['darwin', 'win32'] as const)('the default a first start picks on %s', (platform) => {
  it('is the container without a GPU', async () => {
    expect(await detectContainerMode(makeProbes({ platform }))).toBe('software');
  });

  it.each([
    ['no podman', { answers: { 'podman --version': NOT_FOUND } }],
    ['no virtual machine', { startMachine: () => Promise.reject(new Error('none')) }],
    ['no room for the image', { getFreeBytes: async () => 2 * GB }],
  ])('is the desktop with %s', async (_name, over) => {
    expect(await detectContainerMode(makeProbes({ platform, ...over }))).toBe('off');
  });
});

describe('resolveContainerMode', () => {
  // The config here says nvidia; the machine has an AMD GPU.
  const probes = makeProbes({ sysfsRoot: makeSysfs({ renderD128: '0x1002' }) });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(settingsFile, { force: true });
  });

  it('looks at the machine only before any settings exist', async () => {
    vi.stubEnv('BROWSER_CONTAINER', undefined);
    expect(await resolveContainerMode(probes)).toBe('amd');
    // A file from before the key existed counts too: that install fetches with its own Brave.
    fs.writeFileSync(settingsFile, '{}\n');
    expect(await resolveContainerMode(probes)).toBe('nvidia');
  });

  it('keeps a mode set in the shell', async () => {
    vi.stubEnv('BROWSER_CONTAINER', 'nvidia');
    expect(await resolveContainerMode(probes)).toBe('nvidia');
  });
});

describe('getAgentPrompt', () => {
  const MACHINE = { osName: 'Omarchy', user: 'alex' };

  it('is null when nothing is missing', async () => {
    const checks = await checkContainerDeps('nvidia', makeProbes());
    expect(getAgentPrompt('nvidia', checks, MACHINE)).toBeNull();
  });

  it('names every missing check with its fix, the machine and how to verify', async () => {
    const probes = makeProbes({
      answers: { 'podman --version': NOT_FOUND, 'nvidia-smi -L': NOT_FOUND },
    });
    const checks = await checkContainerDeps('nvidia', probes);
    const prompt = getAgentPrompt('nvidia', checks, MACHINE) ?? '';
    for (const check of checks.filter((c) => c.status !== 'ok')) {
      expect(prompt).toContain(check.title);
      expect(prompt).toContain(check.fix ?? '');
    }
    expect(prompt).toContain('Omarchy');
    expect(prompt).toContain('alex');
    expect(prompt).toContain('podman info');
    expect(prompt).toContain('podman run --rm --device nvidia.com/gpu=all');
    expect(prompt).toMatch(/sudo/);
    expect(prompt).toMatch(/PostingWatch's files/);
  });

  it('verifies amd through the render nodes', async () => {
    const probes = makeProbes({ sysfsRoot: makeSysfs({ renderD128: '0x10de' }) });
    const checks = await checkContainerDeps('amd', probes);
    const prompt = getAgentPrompt('amd', checks, MACHINE) ?? '';
    expect(prompt).toContain('ls -l /dev/dri/render*');
    expect(prompt).not.toContain('nvidia.com/gpu');
  });
});
