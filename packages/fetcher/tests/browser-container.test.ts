import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-container-'));
const logged = vi.hoisted(() => [] as string[]);
const fakeConfig = vi.hoisted(() => ({
  browserContainer: 'nvidia' as 'off' | 'nvidia' | 'amd' | 'intel' | 'software',
  containerProfileRoot: '',
  dataDir: '',
}));

vi.mock('@postingwatch/core/config', () => ({ config: fakeConfig, repoRoot: tmp }));
vi.mock('@postingwatch/core/debug', () => ({ log: (line: string) => logged.push(line) }));
vi.mock('#src/uv.js', () => ({ SIDECAR_SCRIPT: '/repo/packages/browser-sidecar/sidecar.py' }));
vi.mock('#src/anti-bot/sound.js', () => ({
  AUDIO_EXTENSION_DIR: '/repo/packages/fetcher/audio-extension',
}));

// `lines` and `code` are for the spawned `podman build`: what it prints, and how it exits.
type Reply = { stdout?: string; error?: Error; lines?: string[]; code?: number };
// Each test sets how podman answers; the key is the podman subcommand plus its first argument.
let replies: Record<string, Reply> = {};
// For a test whose answers depend on more than the first two arguments.
let respond: ((args: string[]) => Reply | undefined) | null = null;
const calls: string[][] = [];
const execFile = vi.fn((cmd: string, args: string[], ...rest: unknown[]) => {
  const cb = rest.at(-1) as (e: Error | null, r?: unknown) => void;
  calls.push([cmd, ...args]);
  const reply = getReply(args);
  setTimeout(() => cb(reply.error ?? null, { stdout: reply.stdout ?? '', stderr: '' }), 5);
});
function getReply(args: string[]): Reply {
  return respond?.(args) ?? replies[`${args[0]} ${args[1]}`] ?? replies[args[0] ?? ''] ?? {};
}
// Prints the reply's lines, half to stderr as a build does, then closes like a child.
const spawn = vi.fn((cmd: string, args: string[]) => {
  calls.push([cmd, ...args]);
  const reply = getReply(args);
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  setTimeout(() => {
    (reply.lines ?? []).forEach((line, i) =>
      (i % 2 ? child.stdout : child.stderr).write(`${line}\n`),
    );
    child.stdout.end();
    child.stderr.end();
    setTimeout(() => child.emit('close', reply.code ?? 0), 5);
  }, 5);
  return child;
});
vi.mock('node:child_process', () => ({
  execFile: (...args: unknown[]) => execFile(...(args as [string, string[]])),
  spawn: (...args: unknown[]) => spawn(...(args as [string, string[]])),
}));

let processInfo: { type: string; id: number }[] = [];
vi.mock('#src/tab.js', () => ({
  connectCdp: async () => ({
    SystemInfo: { getProcessInfo: async () => ({ processInfo }) },
    close: async () => {},
  }),
}));

const loadModule = () => import('#src/browser-container.js');

beforeEach(() => {
  vi.resetModules();
  calls.length = 0;
  logged.length = 0;
  respond = null;
  replies = {};
  fakeConfig.browserContainer = 'nvidia';
  fakeConfig.containerProfileRoot = path.join(tmp, 'profiles');
  fakeConfig.dataDir = path.join(tmp, 'data');
  fs.mkdirSync(path.join(tmp, 'packages', 'browser-container'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'packages', 'browser-container', 'Dockerfile'), 'FROM x\n');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('ok', { status: 200 })),
  );
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const MOUNTS = [
  { source: '/repo/sidecar', target: '/in/sidecar', isReadOnly: true },
  { source: '/home/profiles', target: '/in/profiles', isReadOnly: false },
];

const TIME_ZONE = 'Asia/Tbilisi';

const valuesAfter = (args: string[], flag: string): string[] =>
  args.flatMap((a, i) => (a === flag ? [args[i + 1] ?? ''] : []));

describe('getContainerRunArgs', () => {
  it('nvidia hands over every GPU as the toolkit names it, and no render node', async () => {
    const { getContainerRunArgs } = await loadModule();
    const args = getContainerRunArgs({
      gpu: { mode: 'nvidia' },
      mounts: MOUNTS,
      timeZone: TIME_ZONE,
      isInMachine: false,
    });
    expect(valuesAfter(args, '--device')).toEqual(['nvidia.com/gpu=all']);
  });

  it.each(['amd', 'intel'] as const)(
    '%s points the browser at the render node it mounts',
    async (mode) => {
      fakeConfig.browserContainer = mode;
      const { getContainerBrowserArgs } = await loadModule();
      expect(getContainerBrowserArgs()).toContain('--render-node-override=/dev/dri/renderD128');
    },
  );

  it('nvidia names no render node, since it mounts none', async () => {
    const { getContainerBrowserArgs } = await loadModule();
    expect(getContainerBrowserArgs().some((arg) => arg.startsWith('--render-node-override'))).toBe(
      false,
    );
  });

  it('nvidia runs the graphics process alone without its sandbox, no other mode does', async () => {
    const { getContainerBrowserArgs } = await loadModule();
    const isGpuSandboxOff = (mode: typeof fakeConfig.browserContainer) => {
      fakeConfig.browserContainer = mode;
      return getContainerBrowserArgs().includes('--disable-gpu-sandbox');
    };
    const modes = ['nvidia', 'amd', 'intel', 'software'] as const;
    expect(modes.filter(isGpuSandboxOff)).toEqual(['nvidia']);
  });

  it.each(['amd', 'intel'] as const)('%s hands over the render node', async (mode) => {
    const { getContainerRunArgs } = await loadModule();
    const gpu = { mode, renderNode: '/dev/dri/renderD129' };
    const args = getContainerRunArgs({
      gpu,
      mounts: MOUNTS,
      timeZone: TIME_ZONE,
      isInMachine: false,
    });
    // Whatever the host numbers it, the browser inside is told renderD128.
    expect(valuesAfter(args, '--device')).toEqual(['/dev/dri/renderD129:/dev/dri/renderD128']);
  });

  it.each(['nvidia', 'amd', 'intel'] as const)(
    '%s: host network, sandbox seccomp, local neko, the mounts it is given',
    async (mode) => {
      const { getContainerRunArgs, BROWSER_IMAGE, BROWSER_CONTAINER_NAME } = await loadModule();
      const gpu = mode === 'nvidia' ? { mode } : { mode, renderNode: '/dev/dri/renderD128' };
      const args = getContainerRunArgs({
        gpu,
        mounts: MOUNTS,
        timeZone: TIME_ZONE,
        isInMachine: false,
      });
      expect(valuesAfter(args, '--name')).toEqual([BROWSER_CONTAINER_NAME]);
      expect(valuesAfter(args, '--network')).toEqual(['host']);
      // Fedora's SELinux denies a container the folders of a home it mounts, unless labels are off.
      expect(valuesAfter(args, '--security-opt')).toEqual(['seccomp=unconfined', 'label=disable']);
      // The container's neko is this user outside, so the profiles it writes belong to them; the
      // image's supervisord starts as root, which rootless podman maps to nobody's account.
      expect(valuesAfter(args, '--userns')).toEqual(['keep-id:uid=1000,gid=1000']);
      expect(valuesAfter(args, '--user')).toEqual(['root']);
      expect(valuesAfter(args, '--shm-size')).toEqual(['2g']);
      const env = valuesAfter(args, '-e');
      expect(env).toContain('NEKO_SERVER_BIND=127.0.0.1:1357');
      expect(env).toContain('NEKO_MEMBER_PROVIDER=noauth');
      expect(valuesAfter(args, '-v')).toEqual([
        '/repo/sidecar:/in/sidecar:ro',
        '/home/profiles:/in/profiles',
        'postingwatch-uv-cache:/home/neko/.cache/uv',
      ]);
      expect(args.at(-1)).toBe(BROWSER_IMAGE);
    },
  );
});

// Podman's virtual machine forwards only published ports, and of WSL's only the TCP ones.
describe('in the virtual machine of macOS and Windows', () => {
  const runArgs = async () => {
    const { getContainerRunArgs } = await loadModule();
    const gpu = { mode: 'software' } as const;
    return getContainerRunArgs({ gpu, mounts: MOUNTS, timeZone: TIME_ZONE, isInMachine: true });
  };

  it('publishes the view, its video and the debugging ports to this computer alone, over TCP', async () => {
    const args = await runArgs();
    expect(args).not.toContain('--network');
    const ports = valuesAfter(args, '-p');
    expect(ports.every((port) => port.startsWith('127.0.0.1:') && !port.endsWith('/udp'))).toBe(
      true,
    );
    const env = valuesAfter(args, '-e');
    // Each service listens on a port that is published under the same number.
    const listensOn = (name: string) =>
      env.find((e) => e.startsWith(`${name}=`))?.replace(/^.*[=:]/, '') ?? 'unset';
    for (const name of ['NEKO_SERVER_BIND', 'NEKO_WEBRTC_TCPMUX', 'POSTINGWATCH_RELAY_PORTS'])
      expect(ports).toContain(`127.0.0.1:${listensOn(name)}:${listensOn(name)}`);
    expect(env).toContain('NEKO_SERVER_BIND=0.0.0.0:1357');
  });

  it('asks for no GPU and no user mapping', async () => {
    const args = await runArgs();
    expect(args).not.toContain('--device');
    expect(args).not.toContain('--userns');
  });

  // Brave refuses a profile locked under another host name, and a container's is new each time.
  it('keeps one host name over every container', async () => {
    expect(valuesAfter(await runArgs(), '--hostname')).toEqual(['postingwatch-browser']);
  });

  it('keeps the profiles in a volume, off the shared folders', async () => {
    fakeConfig.browserContainer = 'software';
    const { getRunOptions } = await loadModule();
    const target = '/postingwatch/profiles';
    const source = (isInMachine: boolean) =>
      getRunOptions(isInMachine).mounts.find((mount) => mount.target === target)?.source;
    expect(source(false)).toBe(fakeConfig.containerProfileRoot);
    expect(source(true)).not.toMatch(/[/\\]/);
  });

  it('draws WebGL on the CPU, which Chromium does only when told', async () => {
    fakeConfig.browserContainer = 'software';
    const { getContainerBrowserArgs } = await loadModule();
    expect(getContainerBrowserArgs()).toContain('--enable-unsafe-swiftshader');
  });
});

describe('toContainerPath', () => {
  it('says where a mounted file is inside', async () => {
    const { toContainerPath, getRunOptions } = await loadModule();
    const profile = path.join(fakeConfig.containerProfileRoot, 'search', 'p1');
    const mount = getRunOptions(false).mounts.find(
      ({ source }) => source === fakeConfig.containerProfileRoot,
    );
    expect(toContainerPath(profile)).toBe(`${mount?.target}/search/p1`);
  });

  it('refuses a file the container cannot see', async () => {
    const { toContainerPath } = await loadModule();
    expect(() => toContainerPath('/etc/passwd')).toThrow(/\/etc\/passwd/);
  });
});

describe("Podman's virtual machine", () => {
  const down = { error: new Error('cannot connect to Podman') };

  it('is started when Podman does not answer, and left alone when it does', async () => {
    const { startPodmanMachine } = await loadModule();
    replies = { info: down };
    await startPodmanMachine();
    expect(calls).toContainEqual(['podman', 'machine', 'start']);
    calls.length = 0;
    replies = {};
    await startPodmanMachine();
    expect(calls).not.toContainEqual(['podman', 'machine', 'start']);
  });

  const isMade = () => calls.some((c) => c[1] === 'machine' && c[2] === 'init');

  it.each([
    ['is made where there is none', { info: down, 'machine inspect': down }, true],
    ['is not made beside one that is off', { info: down }, false],
    ['is not made beside another that answers', { 'machine inspect': down }, false],
    ['is not made without Podman', { '--version': down, info: down, machine: down }, false],
  ] as [string, Record<string, Reply>, boolean][])('%s', async (_name, answers, expected) => {
    const { createPodmanMachine } = await loadModule();
    replies = answers;
    await createPodmanMachine();
    expect(isMade()).toBe(expected);
  });
});

describe('what the page can read about the desktop', () => {
  it('runs on the time zone it is given, the host one by default', async () => {
    const { getContainerRunArgs, getRunOptions } = await loadModule();
    const env = valuesAfter(
      getContainerRunArgs({
        gpu: { mode: 'nvidia' },
        mounts: MOUNTS,
        timeZone: TIME_ZONE,
        isInMachine: false,
      }),
      '-e',
    );
    expect(env).toContain(`TZ=${TIME_ZONE}`);
    expect(getRunOptions().timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it("turns off neko's touchscreen driver, whose image config no longer loads it", async () => {
    const { getContainerRunArgs } = await loadModule();
    const env = valuesAfter(
      getContainerRunArgs({
        gpu: { mode: 'nvidia' },
        mounts: MOUNTS,
        timeZone: TIME_ZONE,
        isInMachine: false,
      }),
      '-e',
    );
    expect(env).toContain('NEKO_DESKTOP_INPUT_ENABLED=false');
  });

  it('paints a 1440x900 screen at 60 Hz, a mode the image adds to xorg.conf', async () => {
    const { getContainerRunArgs } = await loadModule();
    const env = valuesAfter(
      getContainerRunArgs({
        gpu: { mode: 'nvidia' },
        mounts: MOUNTS,
        timeZone: TIME_ZONE,
        isInMachine: false,
      }),
      '-e',
    );
    const screen = env.find((e) => e.startsWith('NEKO_DESKTOP_SCREEN='))?.split('=')[1];
    expect(screen).toBe('1440x900@60');
    // neko switches only to a mode xorg.conf lists, and the stock file lists no 1440x900.
    const [size, rate] = (screen ?? '').split('@');
    const dockerfile = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../browser-container/Dockerfile'),
      'utf8',
    );
    expect(dockerfile).toContain(`Modes "${size}_${rate}.00"`);
  });
});

describe('the neko view', () => {
  it('opens the tab logged in, showing only the stream', async () => {
    const { getBrowserViewUrl } = await loadModule();
    const params = new URL(getBrowserViewUrl()).searchParams;
    expect(params.get('usr')).toBeTruthy();
    expect(params.get('pwd')).toBeTruthy();
    expect(params.get('embed')).toBe('1');
  });

  it('leaves ICE lite off, which kept the stream from ever connecting', async () => {
    const { getContainerRunArgs } = await loadModule();
    const env = valuesAfter(
      getContainerRunArgs({
        gpu: { mode: 'nvidia' },
        mounts: MOUNTS,
        timeZone: TIME_ZONE,
        isInMachine: false,
      }),
      '-e',
    );
    expect(env.some((e) => e.startsWith('NEKO_WEBRTC_ICELITE'))).toBe(false);
  });

  it.each([
    ['amd', 'h264', 'vah264enc'],
    ['nvidia', 'h264', 'nvautogpuh264enc'],
    ['intel', 'vp8', 'vp8enc'],
  ] as const)('%s encodes the screen as %s with %s, at 10 fps', async (mode, codec, encoder) => {
    const { getContainerRunArgs } = await loadModule();
    const gpu = mode === 'nvidia' ? { mode } : { mode, renderNode: '/dev/dri/renderD128' };
    const env = valuesAfter(
      getContainerRunArgs({ gpu, mounts: MOUNTS, timeZone: TIME_ZONE, isInMachine: false }),
      '-e',
    );
    expect(env).toContain(`NEKO_CAPTURE_VIDEO_CODEC=${codec}`);
    const pipeline = env.find((e) => e.startsWith('NEKO_CAPTURE_VIDEO_PIPELINE=')) ?? '';
    expect(pipeline).toContain(`${encoder} name=encoder`);
    expect(pipeline).toContain('framerate=10/1');
    // neko takes the encoded frames from the sink named appsink.
    expect(pipeline).toMatch(/appsink name=appsink$/);
  });
});

describe('findRenderNode', () => {
  const addNode = (root: string, name: string, vendor: string) => {
    fs.mkdirSync(path.join(root, name, 'device'), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'device', 'vendor'), `${vendor}\n`);
  };

  it.each([
    ['amd', '/dev/dri/renderD129'],
    ['intel', '/dev/dri/renderD130'],
  ] as const)('picks the %s node by its vendor id, beside an NVIDIA one', async (mode, node) => {
    const { findRenderNode } = await loadModule();
    const root = fs.mkdtempSync(path.join(tmp, 'drm-'));
    addNode(root, 'renderD128', '0x10de');
    addNode(root, 'renderD129', '0x1002');
    addNode(root, 'renderD130', '0x8086');
    fs.mkdirSync(path.join(root, 'card0'));
    expect(findRenderNode(mode, root)).toBe(node);
  });

  it('returns null with no node of that vendor, or no sysfs at all', async () => {
    const { findRenderNode } = await loadModule();
    const root = fs.mkdtempSync(path.join(tmp, 'drm-'));
    addNode(root, 'renderD128', '0x10de');
    expect(findRenderNode('amd', root)).toBeNull();
    expect(findRenderNode('intel', root)).toBeNull();
    expect(findRenderNode('intel', path.join(tmp, 'missing'))).toBeNull();
  });
});

describe('getSidecarSpawn', () => {
  it('runs the sidecar as neko through podman exec, with no owner pid', async () => {
    const { getSidecarSpawn } = await loadModule();
    expect(getSidecarSpawn()).toEqual({
      command: 'podman',
      args: [
        'exec',
        '-i',
        '-u',
        'neko',
        '-w',
        '/home/neko',
        'postingwatch-browser',
        'uv',
        'run',
        '--script',
        '/postingwatch/browser-sidecar/sidecar.py',
      ],
    });
  });
});

describe('ensureBrowserContainer', () => {
  const subcommands = () => calls.map((c) => c[1]);
  // -d is the browser's own container; a build also runs a throwaway one.
  const starts = () => calls.filter((c) => c[1] === 'run' && c.includes('-d'));

  async function getCurrentLabels() {
    const mod = await loadModule();
    return { context: mod.getContextHash(path.join(tmp, 'packages', 'browser-container')), mod };
  }

  it('builds when the image label is stale, and uv-syncs the sidecar', async () => {
    const { mod } = await getCurrentLabels();
    replies = {
      'image inspect': { stdout: 'old-hash\n' },
      inspect: { error: new Error('No such container') },
    };
    await mod.ensureBrowserContainer();
    const build = calls.find((c) => c[1] === 'build');
    expect(build).toBeDefined();
    expect(build).toContain('postingwatch-browser');
    expect(subcommands()).toContain('run');
    expect(calls.some((c) => c.includes('sync') && c.includes('--script'))).toBe(true);
  });

  it('reuses a running container whose spec matches: no build, rm or run', async () => {
    const { mod, context } = await getCurrentLabels();
    const spec = mod.getRunSpec([...mod.getContainerRunArgs(mod.getRunOptions()), context]);
    replies = {
      'image inspect': { stdout: `${context}\n` },
      inspect: { stdout: `true ${spec}\n` },
    };
    await mod.ensureBrowserContainer();
    expect(subcommands()).not.toContain('build');
    expect(subcommands()).not.toContain('rm');
    expect(subcommands()).not.toContain('run');
  });

  it('replaces a container whose spec differs: rm, then run', async () => {
    const { mod, context } = await getCurrentLabels();
    replies = {
      'image inspect': { stdout: `${context}\n` },
      inspect: { stdout: 'true stale-spec\n' },
    };
    await mod.ensureBrowserContainer();
    const order = subcommands();
    expect(order.indexOf('rm')).toBeGreaterThan(-1);
    expect(order.indexOf('run')).toBeGreaterThan(order.indexOf('rm'));
    const run = calls.find((c) => c[1] === 'run') ?? [];
    expect(valuesAfter(run, '--label')[0]).toMatch(/^postingwatch\.spec=[0-9a-f]{64}$/);
  });

  // Two starts against podman's state as the first left it, the image's files edited between them.
  it('replaces a running container once its image is rebuilt, its run args unchanged', async () => {
    replies = {
      'image inspect': { stdout: 'none\n' },
      inspect: { error: new Error('No such container') },
    };
    await (await loadModule()).ensureBrowserContainer();
    const build = () => calls.find((c) => c[1] === 'build') ?? [];
    const label = (call: string[] = []) => valuesAfter(call, '--label')[0];
    const imageLabel = label(build())!.split('=')[1];
    const containerLabel = label(starts()[0])!.split('=')[1];

    fs.writeFileSync(path.join(tmp, 'packages', 'browser-container', 'Dockerfile'), 'FROM y\n');
    vi.resetModules();
    calls.length = 0;
    replies = {
      'image inspect': { stdout: `${imageLabel}\n` },
      inspect: { stdout: `true ${containerLabel}\n` },
    };
    await (await loadModule()).ensureBrowserContainer();
    expect(subcommands()).toEqual(expect.arrayContaining(['build', 'rm', 'run']));
  });

  // `pnpm start --open` and a fetch it starts are two processes, each finding no container.
  it('takes the container another process started in between, removing nothing', async () => {
    const { mod, context } = await getCurrentLabels();
    const spec = mod.getRunSpec([...mod.getContainerRunArgs(mod.getRunOptions()), context]);
    let inspects = 0;
    respond = (args) => {
      if (args[0] === 'image') return { stdout: `${context}\n` };
      if (args[0] === 'run')
        return { error: new Error('Conflict. The container name is already in use') };
      if (args[0] !== 'inspect') return undefined;
      inspects += 1;
      return inspects === 1
        ? { error: new Error('No such container') }
        : { stdout: `true ${spec}\n` };
    };
    await expect(mod.ensureBrowserContainer()).resolves.toBeUndefined();
    expect(subcommands()).not.toContain('rm');
  });

  it('still fails when run fails and no matching container came up', async () => {
    const { mod, context } = await getCurrentLabels();
    respond = (args) => {
      if (args[0] === 'image') return { stdout: `${context}\n` };
      if (args[0] === 'run') return { error: new Error('could not select device driver') };
      return args[0] === 'inspect' ? { error: new Error('No such container') } : undefined;
    };
    await expect(mod.ensureBrowserContainer()).rejects.toThrow('could not select device driver');
  });

  it('runs the sequence once for two concurrent callers', async () => {
    const { mod } = await getCurrentLabels();
    replies = {
      'image inspect': { error: new Error('No such image') },
      inspect: { error: new Error('No such container') },
    };
    await Promise.all([mod.ensureBrowserContainer(), mod.ensureBrowserContainer()]);
    expect(subcommands().filter((s) => s === 'build')).toHaveLength(1);
    expect(starts()).toHaveLength(1);
  });

  // The API outlives the container: the user or a fetch run's end can stop it.
  describe('a later call in the same process', () => {
    const NO_CONTAINER = {
      'image inspect': { stdout: 'x' },
      inspect: { error: new Error('No such container') },
    };

    it('runs no podman at all while neko still answers', async () => {
      const { mod } = await getCurrentLabels();
      replies = NO_CONTAINER;
      await mod.ensureBrowserContainer();
      calls.length = 0;
      await mod.ensureBrowserContainer();
      expect(calls).toEqual([]);
    });

    it('starts the container again once neko stopped answering, once for concurrent callers', async () => {
      const { mod } = await getCurrentLabels();
      replies = NO_CONTAINER;
      await mod.ensureBrowserContainer();
      calls.length = 0;
      let isNekoUp = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          if (!isNekoUp) throw new Error('connect ECONNREFUSED 127.0.0.1:1357');
          return new Response('ok', { status: 200 });
        }),
      );
      respond = (args) => {
        if (args[0] === 'run') isNekoUp = true;
        return undefined;
      };
      await Promise.all([mod.ensureBrowserContainer(), mod.ensureBrowserContainer()]);
      expect(starts()).toHaveLength(1);
    });
  });

  it('names BROWSER_CONTAINER=off when podman is not installed, and retries next call', async () => {
    const { mod } = await getCurrentLabels();
    replies = { '--version': { error: new Error('spawn podman ENOENT') } };
    await expect(mod.ensureBrowserContainer()).rejects.toThrow(/BROWSER_CONTAINER.*off/);
    replies = {
      'image inspect': { stdout: 'x' },
      inspect: { error: new Error('No such container') },
    };
    await expect(mod.ensureBrowserContainer()).resolves.toBeUndefined();
  });

  it('creates the profile root on the host, which podman refuses to mount while it is missing', async () => {
    const { mod } = await getCurrentLabels();
    replies = {
      'image inspect': { stdout: 'x' },
      inspect: { error: new Error('No such container') },
    };
    await mod.ensureBrowserContainer();
    expect(fs.existsSync(fakeConfig.containerProfileRoot)).toBe(true);
  });
});

describe('buildBrowserImage', () => {
  const contextHash = async () =>
    (await loadModule()).getContextHash(path.join(tmp, 'packages', 'browser-container'));

  it('answers fresh and builds nothing when the image label matches', async () => {
    replies = { 'image inspect': { stdout: `${await contextHash()}\n` } };
    const { buildBrowserImage } = await loadModule();
    const lines: string[] = [];
    await expect(buildBrowserImage((line) => lines.push(line))).resolves.toBe('fresh');
    expect(calls.some((c) => c[1] === 'build')).toBe(false);
    expect(lines).toEqual([]);
  });

  it('streams every build line, labelled, and answers built', async () => {
    replies = {
      'image inspect': { stdout: 'old-hash\n' },
      build: {
        lines: ['#1 [internal] load build definition', '#2 FROM nvidia-base', '#3 DONE 0.1s'],
      },
    };
    const { buildBrowserImage } = await loadModule();
    const lines: string[] = [];
    await expect(buildBrowserImage((line) => lines.push(line))).resolves.toBe('built');
    expect(lines.toSorted()).toEqual([
      '#1 [internal] load build definition',
      '#2 FROM nvidia-base',
      '#3 DONE 0.1s',
    ]);
    const build = calls.find((c) => c[1] === 'build') ?? [];
    expect(valuesAfter(build, '--label')).toEqual([`postingwatch.context=${await contextHash()}`]);
    expect(valuesAfter(build, '-t')).toEqual(['postingwatch-browser']);
  });

  // neko publishes no arm64 NVIDIA base, so on Apple silicon the build failed at its first line.
  it.each([
    ['arm64', ['BASE=base']],
    ['amd64', []],
  ])('on %s builds on the base neko has for it', async (arch, buildArgs) => {
    replies = { 'image inspect': { stdout: 'old-hash\n' }, info: { stdout: `${arch}\n` } };
    const { buildBrowserImage } = await loadModule();
    await buildBrowserImage(() => {});
    const build = calls.find((c) => c[1] === 'build') ?? [];
    expect(valuesAfter(build, '--build-arg')).toEqual(buildArgs);
  });

  // Podman copies the image to the mapped user on its first container, which took 88 s of a first launch.
  it("runs the image once under the browser's own mapping, so the first start does not wait on it", async () => {
    replies = { 'image inspect': { stdout: 'old-hash\n' } };
    const { buildBrowserImage, getContainerRunArgs } = await loadModule();
    await buildBrowserImage(() => {});
    const order = calls.map((c) => c[1]).filter((sub) => sub === 'build' || sub === 'run');
    expect(order).toEqual(['build', 'run']);
    const run = calls.find((c) => c[1] === 'run') ?? [];
    const browserArgs = getContainerRunArgs({
      gpu: { mode: 'nvidia' },
      mounts: [],
      timeZone: TIME_ZONE,
      isInMachine: false,
    });
    expect(valuesAfter(run, '--userns')).toEqual(valuesAfter(browserArgs, '--userns'));
    expect(run).toContain('--rm');
  });

  it('rejects with the exit code and the last lines when the build fails', async () => {
    const output = Array.from({ length: 50 }, (_, i) => `line ${i}`);
    replies = {
      'image inspect': { error: new Error('No such image') },
      build: { lines: [...output, 'ERROR: failed to solve: no space left on device'], code: 1 },
    };
    const { buildBrowserImage } = await loadModule();
    const message = await buildBrowserImage(() => {}).then(
      () => 'resolved',
      (e: unknown) => (e instanceof Error ? e.message : 'not an Error'),
    );
    expect(message).toContain('code 1');
    expect(message).toContain('no space left on device');
    // Only the tail: a cold build prints thousands of lines.
    expect(message).not.toContain('line 0\n');
  });

  it('runs one build for two concurrent callers, both hearing its lines', async () => {
    replies = {
      'image inspect': { error: new Error('No such image') },
      build: { lines: ['#1 DONE'] },
    };
    const { buildBrowserImage } = await loadModule();
    const first: string[] = [];
    const second: string[] = [];
    await Promise.all([
      buildBrowserImage((line) => first.push(line)),
      buildBrowserImage((line) => second.push(line)),
    ]);
    expect(calls.filter((c) => c[1] === 'build')).toHaveLength(1);
    expect(first).toEqual(['#1 DONE']);
    expect(second).toEqual(['#1 DONE']);
  });

  it('builds again on the next call once one has failed', async () => {
    replies = {
      'image inspect': { error: new Error('No such image') },
      build: { code: 1 },
    };
    const { buildBrowserImage } = await loadModule();
    await expect(buildBrowserImage(() => {})).rejects.toThrow();
    replies = { 'image inspect': { error: new Error('No such image') } };
    await expect(buildBrowserImage(() => {})).resolves.toBe('built');
    expect(calls.filter((c) => c[1] === 'build')).toHaveLength(2);
  });
});

describe('stopBrowserContainer', () => {
  it('stops the container, giving Brave time to close its profiles', async () => {
    const { stopBrowserContainer } = await loadModule();
    await stopBrowserContainer();
    expect(calls).toEqual([['podman', 'stop', '--time', '10', 'postingwatch-browser']]);
  });

  it('takes no container, or no podman at all, as nothing to stop', async () => {
    const { stopBrowserContainer } = await loadModule();
    replies = { stop: { error: new Error('Error response from daemon: No such container') } };
    await expect(stopBrowserContainer()).resolves.toBeUndefined();
    replies = {
      stop: { error: Object.assign(new Error('spawn podman ENOENT'), { code: 'ENOENT' }) },
    };
    await expect(stopBrowserContainer()).resolves.toBeUndefined();
  });
});

describe('raiseContainerWindow', () => {
  const activated = () => calls.filter((c) => c.includes('windowactivate')).map((c) => c.at(-1));

  // The port asked for is not the one on the browser's command line where the sidecar relays it, so
  // the browser names its own pid.
  it('activates the visible window of the browser answering on that port', async () => {
    const { raiseContainerWindow } = await loadModule();
    processInfo = [
      { type: 'gpu-process', id: 300 },
      { type: 'browser', id: 244 },
    ];
    // Brave's main process also owns a hidden window, listed first unless only visible ones are asked for.
    respond = (args) => {
      if (!args.includes('search')) return {};
      if (args.at(-1) !== '244') return { error: new Error('no window') };
      return {
        stdout: args.includes('--onlyvisible') ? '12582915\n' : '14680065\n12582915\n',
      };
    };
    await raiseContainerWindow(1360);
    expect(activated()).toEqual(['12582915']);
  });

  it('activates nothing when the browser owns no window, and warns instead of throwing', async () => {
    const { raiseContainerWindow } = await loadModule();
    processInfo = [{ type: 'browser', id: 244 }];
    replies = { exec: { error: new Error('boom') } };
    await expect(raiseContainerWindow(1360)).resolves.toBeUndefined();
    expect(activated()).toEqual([]);
    expect(logged.some((l) => l.includes('boom'))).toBe(true);
  });
});

describe('the image', () => {
  // A new volume takes the owner of the folder it mounts over, and root's where the image has none: Brave
  // could then write no profile, and every launch in Podman's machine failed (Mac VM, 2026-12-29).
  it("makes a folder of the browser's own user for every volume mounted over it", async () => {
    fakeConfig.browserContainer = 'software';
    const { getContainerRunArgs, getRunOptions } = await loadModule();
    const mounts = valuesAfter(getContainerRunArgs(getRunOptions(true)), '-v');
    const volumes = mounts.filter((mount) => !mount.startsWith('/'));
    expect(volumes.length).toBeGreaterThan(0);
    const dockerfile = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../browser-container/Dockerfile'),
      'utf8',
    );
    const owned = /^RUN install -d -o neko -g neko (.+)$/m.exec(dockerfile)?.[1]?.split(' ') ?? [];
    for (const volume of volumes) expect(owned).toContain(volume.split(':')[1]);
  });

  // Others in Brave's policy map change headers, navigator values or farbling.
  it("turns off Brave's usage reports and its bar about flags by machine policy, and nothing else", () => {
    const context = path.resolve(import.meta.dirname, '../../browser-container');
    const dockerfile = fs.readFileSync(path.join(context, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('COPY brave-policies.json /etc/brave/policies/managed/');
    const policies: unknown = JSON.parse(
      fs.readFileSync(path.join(context, 'brave-policies.json'), 'utf8'),
    );
    expect(policies).toEqual({
      BraveP3AEnabled: false,
      BraveStatsPingEnabled: false,
      CommandLineFlagSecurityWarningsEnabled: false,
      MetricsReportingEnabled: false,
    });
  });
});
