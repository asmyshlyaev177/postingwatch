import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-container-'));
const logged = vi.hoisted(() => [] as string[]);
const fakeConfig = vi.hoisted(() => ({
  browserContainer: 'nvidia' as 'off' | 'nvidia' | 'amd' | 'intel',
  containerProfileRoot: '',
  dataDir: '',
}));

vi.mock('@postingwatch/core/config', () => ({ config: fakeConfig, repoRoot: tmp }));
vi.mock('@postingwatch/core/debug', () => ({ log: (line: string) => logged.push(line) }));
vi.mock('#src/uv.js', () => ({ SIDECAR_SCRIPT: '/repo/packages/browser-sidecar/sidecar.py' }));
vi.mock('#src/anti-bot/sound.js', () => ({
  AUDIO_EXTENSION_DIR: '/repo/packages/fetcher/audio-extension',
}));

// `lines` and `code` are for the spawned `docker build`: what it prints, and how it exits.
type Reply = { stdout?: string; error?: Error; lines?: string[]; code?: number };
// Each test sets how docker answers; the key is the docker subcommand plus its first argument.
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
// Prints the reply's lines, half to stderr as `--progress=plain` does, then closes like a child.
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

const loadModule = () => import('#src/browser-container.js');

beforeEach(() => {
  vi.resetModules();
  calls.length = 0;
  logged.length = 0;
  respond = null;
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
  { path: '/repo/packages/browser-sidecar', isReadOnly: true },
  { path: '/repo/packages/fetcher/audio-extension', isReadOnly: true },
  { path: '/profiles', isReadOnly: false },
];

const TIME_ZONE = 'Asia/Tbilisi';

const valuesAfter = (args: string[], flag: string): string[] =>
  args.flatMap((a, i) => (a === flag ? [args[i + 1] ?? ''] : []));

describe('getContainerRunArgs', () => {
  it('nvidia hands over every GPU and no device node', async () => {
    const { getContainerRunArgs } = await loadModule();
    const args = getContainerRunArgs({
      gpu: { mode: 'nvidia' },
      mounts: MOUNTS,
      timeZone: TIME_ZONE,
    });
    expect(valuesAfter(args, '--gpus')).toEqual(['all']);
    expect(valuesAfter(args, '-e')).toContain('NVIDIA_DRIVER_CAPABILITIES=all');
    expect(args).not.toContain('--device');
    expect(args).not.toContain('--group-add');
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

  it.each(['amd', 'intel'] as const)(
    '%s hands over the render node and its group, no --gpus',
    async (mode) => {
      const { getContainerRunArgs } = await loadModule();
      const gpu = { mode, renderNode: '/dev/dri/renderD129', renderGid: 987 };
      const args = getContainerRunArgs({ gpu, mounts: MOUNTS, timeZone: TIME_ZONE });
      // Whatever the host numbers it, the browser inside is told renderD128.
      expect(valuesAfter(args, '--device')).toEqual(['/dev/dri/renderD129:/dev/dri/renderD128']);
      expect(valuesAfter(args, '--group-add')).toEqual(['987']);
      expect(args).not.toContain('--gpus');
    },
  );

  it.each(['nvidia', 'amd', 'intel'] as const)(
    '%s: host network, sandbox seccomp, local neko, same-path mounts',
    async (mode) => {
      const { getContainerRunArgs, BROWSER_IMAGE, BROWSER_CONTAINER_NAME } = await loadModule();
      const gpu =
        mode === 'nvidia' ? { mode } : { mode, renderNode: '/dev/dri/renderD128', renderGid: 987 };
      const args = getContainerRunArgs({ gpu, mounts: MOUNTS, timeZone: TIME_ZONE });
      expect(valuesAfter(args, '--name')).toEqual([BROWSER_CONTAINER_NAME]);
      expect(valuesAfter(args, '--network')).toEqual(['host']);
      expect(valuesAfter(args, '--security-opt')).toEqual(['seccomp=unconfined']);
      expect(valuesAfter(args, '--shm-size')).toEqual(['2g']);
      const env = valuesAfter(args, '-e');
      expect(env).toContain('NEKO_SERVER_BIND=127.0.0.1:1357');
      expect(env).toContain('NEKO_MEMBER_PROVIDER=noauth');
      expect(valuesAfter(args, '-v')).toEqual([
        '/repo/packages/browser-sidecar:/repo/packages/browser-sidecar:ro',
        '/repo/packages/fetcher/audio-extension:/repo/packages/fetcher/audio-extension:ro',
        '/profiles:/profiles',
        'postingwatch-uv-cache:/home/neko/.cache/uv',
      ]);
      expect(args.at(-1)).toBe(BROWSER_IMAGE);
    },
  );
});

describe('what the page can read about the desktop', () => {
  it('runs on the time zone it is given, the host one by default', async () => {
    const { getContainerRunArgs, getRunOptions } = await loadModule();
    const env = valuesAfter(
      getContainerRunArgs({ gpu: { mode: 'nvidia' }, mounts: MOUNTS, timeZone: TIME_ZONE }),
      '-e',
    );
    expect(env).toContain(`TZ=${TIME_ZONE}`);
    expect(getRunOptions().timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it("turns off neko's touchscreen driver, whose image config no longer loads it", async () => {
    const { getContainerRunArgs } = await loadModule();
    const env = valuesAfter(
      getContainerRunArgs({ gpu: { mode: 'nvidia' }, mounts: MOUNTS, timeZone: TIME_ZONE }),
      '-e',
    );
    expect(env).toContain('NEKO_DESKTOP_INPUT_ENABLED=false');
  });

  it('paints a 1440x900 screen at 60 Hz, a mode the image adds to xorg.conf', async () => {
    const { getContainerRunArgs } = await loadModule();
    const env = valuesAfter(
      getContainerRunArgs({ gpu: { mode: 'nvidia' }, mounts: MOUNTS, timeZone: TIME_ZONE }),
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
      getContainerRunArgs({ gpu: { mode: 'nvidia' }, mounts: MOUNTS, timeZone: TIME_ZONE }),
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
    const gpu =
      mode === 'nvidia' ? { mode } : { mode, renderNode: '/dev/dri/renderD128', renderGid: 987 };
    const env = valuesAfter(
      getContainerRunArgs({ gpu, mounts: MOUNTS, timeZone: TIME_ZONE }),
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
  it('runs the sidecar as neko through docker exec, with no owner pid', async () => {
    const { getSidecarSpawn } = await loadModule();
    expect(getSidecarSpawn()).toEqual({
      command: 'docker',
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
        '/repo/packages/browser-sidecar/sidecar.py',
      ],
    });
  });
});

describe('ensureBrowserContainer', () => {
  const subcommands = () => calls.map((c) => c[1]);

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

  // Two starts against docker's state as the first left it, the image's files edited between them.
  it('replaces a running container once its image is rebuilt, its run args unchanged', async () => {
    replies = {
      'image inspect': { stdout: 'none\n' },
      inspect: { error: new Error('No such container') },
    };
    await (await loadModule()).ensureBrowserContainer();
    const label = (sub: string) => valuesAfter(calls.find((c) => c[1] === sub) ?? [], '--label')[0];
    const imageLabel = label('build')!.split('=')[1];
    const containerLabel = label('run')!.split('=')[1];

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
    expect(subcommands().filter((s) => s === 'run')).toHaveLength(1);
  });

  // The API outlives the container: the user, a fetch run's end or docker itself can stop it.
  describe('a later call in the same process', () => {
    const NO_CONTAINER = {
      'image inspect': { stdout: 'x' },
      inspect: { error: new Error('No such container') },
    };

    it('runs no docker at all while neko still answers', async () => {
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
      expect(subcommands().filter((s) => s === 'run')).toHaveLength(1);
    });
  });

  it('names BROWSER_CONTAINER=off when docker is unreachable, and retries next call', async () => {
    const { mod } = await getCurrentLabels();
    replies = { version: { error: new Error('Cannot connect to the Docker daemon') } };
    await expect(mod.ensureBrowserContainer()).rejects.toThrow(/BROWSER_CONTAINER.*off/);
    replies = {
      'image inspect': { stdout: 'x' },
      inspect: { error: new Error('No such container') },
    };
    await expect(mod.ensureBrowserContainer()).resolves.toBeUndefined();
  });

  it('creates the profile root on the host before docker can create it as root', async () => {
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

  it('streams every build line, labelled and in plain progress, and answers built', async () => {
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
    expect(build).toContain('--progress=plain');
    expect(valuesAfter(build, '--label')).toEqual([`postingwatch.context=${await contextHash()}`]);
    expect(valuesAfter(build, '-t')).toEqual(['postingwatch-browser']);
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
    expect(calls).toEqual([['docker', 'stop', '--time', '10', 'postingwatch-browser']]);
  });

  it('takes no container, or no docker at all, as nothing to stop', async () => {
    const { stopBrowserContainer } = await loadModule();
    replies = { stop: { error: new Error('Error response from daemon: No such container') } };
    await expect(stopBrowserContainer()).resolves.toBeUndefined();
    replies = {
      stop: { error: Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }) },
    };
    await expect(stopBrowserContainer()).resolves.toBeUndefined();
  });
});

describe('raiseContainerWindow', () => {
  // As measured 2026-10-21: the launcher script and the browser both carry the flag, only the browser a window.
  it('activates the window of whichever matching process owns one', async () => {
    const { raiseContainerWindow } = await loadModule();
    // Brave's main process also owns a hidden window, listed first unless only visible ones are asked for.
    const windowsOf = (pid: string, isVisibleOnly: boolean): string | undefined => {
      if (pid !== '244') return undefined;
      return isVisibleOnly ? '12582915\n' : '14680065\n12582915\n';
    };
    respond = (args) => {
      if (args.includes('pgrep')) return { stdout: '237\n244\n' };
      if (!args.includes('--pid')) return { stdout: '' };
      const windows = windowsOf(
        args[args.indexOf('--pid') + 1] ?? '',
        args.includes('--onlyvisible'),
      );
      return windows ? { stdout: windows } : { error: new Error('no window') };
    };
    await raiseContainerWindow(9222);
    expect(calls[0]).toEqual([
      'docker',
      'exec',
      'postingwatch-browser',
      'pgrep',
      '-f',
      '--',
      '--remote-debugging-port=9222( |$)',
    ]);
    expect(calls.at(-1)).toEqual([
      'docker',
      'exec',
      '-u',
      'neko',
      'postingwatch-browser',
      'xdotool',
      'windowactivate',
      '12582915',
    ]);
  });

  it('activates nothing when no matching process owns a window', async () => {
    const { raiseContainerWindow } = await loadModule();
    respond = (args) =>
      args.includes('pgrep') ? { stdout: '237\n' } : { error: new Error('no window') };
    await raiseContainerWindow(9222);
    expect(calls.some((c) => c.includes('windowactivate'))).toBe(false);
  });

  it('warns instead of throwing when docker fails', async () => {
    const { raiseContainerWindow } = await loadModule();
    replies = { exec: { error: new Error('boom') } };
    await expect(raiseContainerWindow(9222)).resolves.toBeUndefined();
    expect(logged.some((l) => l.includes('boom'))).toBe(true);
  });
});

describe('the image', () => {
  // Only reporting policies: others in Brave's policy map change headers, navigator values or farbling.
  it("turns Brave's usage reports off through a machine policy, and nothing else", () => {
    const context = path.resolve(import.meta.dirname, '../../browser-container');
    const dockerfile = fs.readFileSync(path.join(context, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('COPY brave-policies.json /etc/brave/policies/managed/');
    const policies: unknown = JSON.parse(
      fs.readFileSync(path.join(context, 'brave-policies.json'), 'utf8'),
    );
    expect(policies).toEqual({
      BraveP3AEnabled: false,
      BraveStatsPingEnabled: false,
      MetricsReportingEnabled: false,
    });
  });
});
