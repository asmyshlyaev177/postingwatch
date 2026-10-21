import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterAll } from 'vitest';
import type { ContainerCheck } from '@postingwatch/api/contract';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'container-deps-'));

vi.mock('@postingwatch/core/config', () => ({
  config: {
    browserContainer: 'nvidia',
    containerProfileRoot: '/data/container-profiles',
    dataDir: '',
  },
  repoRoot: '/repo',
}));
vi.mock('@postingwatch/core/debug', () => ({ log: vi.fn() }));
vi.mock('#src/uv.js', () => ({ SIDECAR_SCRIPT: '/repo/packages/browser-sidecar/sidecar.py' }));
vi.mock('#src/anti-bot/sound.js', () => ({ AUDIO_EXTENSION_DIR: '/repo/audio-extension' }));

import { checkContainerDeps, getAgentPrompt } from '#src/browser-container-deps.js';
import type { CommandResult, DepsProbes } from '#src/browser-container-deps.js';

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ok = (stdout: string): CommandResult => ({ code: 0, stdout, stderr: '' });
const failed = (stderr: string): CommandResult => ({ code: 1, stdout: '', stderr });
const NOT_FOUND: CommandResult = { code: null, stdout: '', stderr: 'spawn docker ENOENT' };

// `docker info` as this machine printed it on 2026-10-21, with the NVIDIA toolkit set up.
const INFO_WITH_RUNTIME = ' Runtimes: runc io.containerd.runc.v2 nvidia\n Default Runtime: runc\n';
const INFO_PLAIN = ' Runtimes: runc io.containerd.runc.v2\n Default Runtime: runc\n';
const INFO_WITH_CDI =
  ' Runtimes: runc io.containerd.runc.v2\n CDI spec directories:\n  cdi: nvidia.com/gpu=all\n';

const DAEMON_DOWN =
  'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';
const NO_PERMISSION =
  'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock: Get "http://%2Fvar%2Frun%2Fdocker.sock/v1.47/version": dial unix /var/run/docker.sock: connect: permission denied';

/** Answers keyed by the command and its first argument, e.g. `docker version`. */
type Answers = Record<string, CommandResult>;

const HEALTHY: Answers = {
  'docker --version': ok('Docker version 28.5.1, build e180ab8\n'),
  'docker version': ok('28.5.1\n'),
  'docker info': ok(INFO_WITH_RUNTIME),
  'docker info --format': ok('/var/lib/docker\n'),
  'nvidia-smi -L': ok('GPU 0: NVIDIA GeForce RTX 4050 Laptop GPU (UUID: GPU-1234)\n'),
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
    runCommand: async (cmd, args) => {
      const key =
        args[0] === 'info' && args[1] === '--format' ? `${cmd} info --format` : `${cmd} ${args[0]}`;
      return answers[key] ?? NOT_FOUND;
    },
    sysfsRoot: makeSysfs({ renderD128: '0x10de' }),
    getFreeBytes: async () => 50 * GB,
    uid: 1000,
    user: 'alex',
    isImageBuilt: async () => false,
    ...over,
  };
}

const byId = (checks: ContainerCheck[], id: ContainerCheck['id']) =>
  checks.find((c) => c.id === id);
const ids = (checks: ContainerCheck[]) => checks.map((c) => c.id);

describe('checkContainerDeps', () => {
  it('passes every check on a set-up NVIDIA machine, in order', async () => {
    const checks = await checkContainerDeps('nvidia', makeProbes());
    expect(ids(checks)).toEqual(['platform', 'docker-cli', 'docker-daemon', 'gpu', 'disk', 'uid']);
    expect(checks.every((c) => c.status === 'ok' && c.fix === null)).toBe(true);
  });

  it('is missing off Linux, saying to set it back to off', async () => {
    const checks = await checkContainerDeps('nvidia', makeProbes({ platform: 'darwin' }));
    const platform = byId(checks, 'platform');
    expect(platform?.status).toBe('missing');
    expect(platform?.detail).toContain('darwin');
    expect(platform?.fix).toMatch(/Linux/);
    expect(platform?.fix).toMatch(/off/);
  });

  it.each([
    ['arch', 'ID=omarchy\nID_LIKE=arch\n', 'sudo pacman -S docker'],
    ['debian', 'ID=ubuntu\nID_LIKE=debian\n', 'sudo apt install docker.io'],
    ['fedora', 'ID=fedora\n', 'sudo dnf install moby-engine'],
    ['another distro', 'ID=gentoo\n', 'https://docs.docker.com/engine/install/'],
  ])('docker-cli missing on %s names its install command', async (_name, osRelease, command) => {
    const probes = makeProbes({
      readOsRelease: () => osRelease,
      answers: { 'docker --version': NOT_FOUND },
    });
    const checks = await checkContainerDeps('nvidia', probes);
    const cli = byId(checks, 'docker-cli');
    expect(cli?.status).toBe('missing');
    expect(cli?.detail).toBeTruthy();
    expect(cli?.fix).toContain(command);
    expect(cli?.fix).toContain('sudo systemctl enable --now docker');
  });

  it('a stopped daemon gets the start command, with docker’s own line as detail', async () => {
    const probes = makeProbes({ answers: { 'docker version': failed(`${DAEMON_DOWN}\n`) } });
    const daemon = byId(await checkContainerDeps('nvidia', probes), 'docker-daemon');
    expect(daemon?.status).toBe('missing');
    expect(daemon?.detail).toBe(DAEMON_DOWN);
    expect(daemon?.fix).toContain('sudo systemctl enable --now docker');
    expect(daemon?.fix).not.toContain('usermod');
  });

  it('a refused socket gets the docker group, and says the group is root-equivalent', async () => {
    const probes = makeProbes({ answers: { 'docker version': failed(`${NO_PERMISSION}\n`) } });
    const daemon = byId(await checkContainerDeps('nvidia', probes), 'docker-daemon');
    expect(daemon?.status).toBe('missing');
    expect(daemon?.fix).toContain('sudo usermod -aG docker $USER');
    expect(daemon?.fix).toMatch(/log out/i);
    expect(daemon?.fix).toMatch(/root/);
    expect(daemon?.fix).not.toContain('systemctl');
  });

  it('with no daemon, leaves out the disk and the toolkit, and still checks the driver', async () => {
    const probes = makeProbes({ answers: { 'docker version': failed(DAEMON_DOWN) } });
    const checks = await checkContainerDeps('nvidia', probes);
    expect(ids(checks)).toEqual(['platform', 'docker-cli', 'docker-daemon', 'gpu', 'uid']);
    const gpu = byId(checks, 'gpu');
    expect(gpu?.status).toBe('ok');
    expect(gpu?.detail).toContain('RTX 4050');
    expect(gpu?.fix).toBeNull();
  });

  it('with no docker at all, leaves out the daemon check too', async () => {
    const probes = makeProbes({ answers: { 'docker --version': NOT_FOUND } });
    expect(ids(await checkContainerDeps('nvidia', probes))).toEqual([
      'platform',
      'docker-cli',
      'gpu',
      'uid',
    ]);
  });

  it.each([
    ['the nvidia runtime', INFO_WITH_RUNTIME],
    ['an nvidia.com/gpu CDI device', INFO_WITH_CDI],
  ])('nvidia with %s is ok', async (_name, info) => {
    const probes = makeProbes({ answers: { 'docker info': ok(info) } });
    expect(byId(await checkContainerDeps('nvidia', probes), 'gpu')?.status).toBe('ok');
  });

  it('nvidia without the toolkit is missing, with its install and configure steps', async () => {
    const probes = makeProbes({ answers: { 'docker info': ok(INFO_PLAIN) } });
    const gpu = byId(await checkContainerDeps('nvidia', probes), 'gpu');
    expect(gpu?.status).toBe('missing');
    expect(gpu?.detail).toMatch(/runtime/);
    expect(gpu?.fix).toContain('sudo pacman -S nvidia-container-toolkit');
    expect(gpu?.fix).toContain('sudo nvidia-ctk runtime configure --runtime=docker');
    expect(gpu?.fix).toContain('sudo systemctl restart docker');
  });

  it('nvidia without the toolkit on Debian points at NVIDIA’s guide', async () => {
    const probes = makeProbes({
      readOsRelease: () => 'ID=debian\n',
      answers: { 'docker info': ok(INFO_PLAIN) },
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
      answers: { 'nvidia-smi -L': NOT_FOUND, 'docker info': ok(INFO_PLAIN) },
    });
    expect(byId(await checkContainerDeps('amd', probes), 'gpu')?.status).toBe('ok');
  });

  it('under 8 GB free where Docker keeps images is missing, with the GB found', async () => {
    const probes = makeProbes({ getFreeBytes: async () => 5.2 * GB });
    const disk = byId(await checkContainerDeps('nvidia', probes), 'disk');
    expect(disk?.status).toBe('missing');
    expect(disk?.detail).toContain('5.2 GB');
    expect(disk?.detail).toContain('/var/lib/docker');
    expect(disk?.fix).toBeTruthy();
  });

  it('checks no disk once the image is built', async () => {
    const probes = makeProbes({ getFreeBytes: async () => 1 * GB, isImageBuilt: async () => true });
    expect(byId(await checkContainerDeps('nvidia', probes), 'disk')).toBeUndefined();
  });

  it('a Docker root it cannot read is ok, marked not checked', async () => {
    const probes = makeProbes({ answers: { 'docker info --format': failed('boom') } });
    const disk = byId(await checkContainerDeps('nvidia', probes), 'disk');
    expect(disk?.status).toBe('ok');
    expect(disk?.detail).toBe('not checked');
  });

  it('uid 1001 is a warning, not a stop', async () => {
    const uid = byId(await checkContainerDeps('nvidia', makeProbes({ uid: 1001 })), 'uid');
    expect(uid?.status).toBe('warn');
    expect(uid?.detail).toContain('1001');
    expect(uid?.fix).toContain('/data/container-profiles');
  });
});

describe('getAgentPrompt', () => {
  const MACHINE = { osName: 'Omarchy', user: 'alex', uid: 1000 };

  it('is null when nothing is missing', async () => {
    const checks = await checkContainerDeps('nvidia', makeProbes());
    expect(getAgentPrompt('nvidia', checks, MACHINE)).toBeNull();
  });

  it('is null when only a warning stands', async () => {
    const checks = await checkContainerDeps('nvidia', makeProbes({ uid: 1001 }));
    expect(getAgentPrompt('nvidia', checks, MACHINE)).toBeNull();
  });

  it('names every missing check with its fix, the machine and how to verify', async () => {
    const probes = makeProbes({
      uid: 1001,
      answers: { 'docker version': failed(NO_PERMISSION), 'nvidia-smi -L': NOT_FOUND },
    });
    const checks = await checkContainerDeps('nvidia', probes);
    const prompt = getAgentPrompt('nvidia', checks, { ...MACHINE, uid: 1001 }) ?? '';
    for (const check of checks.filter((c) => c.status !== 'ok')) {
      expect(prompt).toContain(check.title);
      expect(prompt).toContain(check.fix ?? '');
    }
    expect(prompt).toContain('Omarchy');
    expect(prompt).toContain('alex');
    expect(prompt).toContain('1001');
    expect(prompt).toContain('docker version');
    expect(prompt).toContain('docker run --rm --gpus all ubuntu nvidia-smi');
    expect(prompt).toMatch(/sudo/);
    expect(prompt).toMatch(/PostingWatch's files/);
  });

  it('verifies amd through the render nodes', async () => {
    const probes = makeProbes({ sysfsRoot: makeSysfs({ renderD128: '0x10de' }) });
    const checks = await checkContainerDeps('amd', probes);
    const prompt = getAgentPrompt('amd', checks, MACHINE) ?? '';
    expect(prompt).toContain('ls -l /dev/dri/render*');
    expect(prompt).not.toContain('--gpus all');
  });
});
