import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ContainerCheck } from '#src/contract.js';

const fakeConfig = vi.hoisted(() => ({
  browserContainer: 'nvidia' as 'off' | 'nvidia' | 'amd' | 'intel',
  dataDir: '/tmp/postingwatch-container-build',
}));
vi.mock('@postingwatch/core/config', () => ({ config: fakeConfig }));
vi.mock('@postingwatch/core/debug', () => ({ log: vi.fn() }));

const OK_CHECKS: ContainerCheck[] = [
  { id: 'platform', status: 'ok', title: 'Linux', detail: 'linux', fix: null },
  { id: 'gpu', status: 'ok', title: 'NVIDIA GPU', detail: 'RTX 4050', fix: null },
];
const MISSING_CHECKS: ContainerCheck[] = [
  OK_CHECKS[0]!,
  {
    id: 'docker-daemon',
    status: 'missing',
    title: 'Docker running',
    detail: 'Cannot connect to the Docker daemon',
    fix: 'sudo systemctl enable --now docker',
  },
];

const checkContainerDeps = vi.fn(async (_mode: string) => OK_CHECKS);
const getAgentPrompt = vi.fn(() => 'the prompt');
vi.mock('@postingwatch/fetcher/browser-container-deps', () => ({
  checkContainerDeps: (mode: string) => checkContainerDeps(mode),
  getAgentPrompt: () => getAgentPrompt(),
  getMachineInfo: () => ({ osName: 'Omarchy', user: 'alex', uid: 1000 }),
}));

// Each test decides what the build prints and how it ends.
let buildLines: string[] = [];
let buildError: Error | null = null;
let releaseBuild: (() => void) | null = null;
const buildBrowserImage = vi.fn(async (onLine: (line: string) => void) => {
  for (const line of buildLines) onLine(line);
  await new Promise<void>((resolve) => {
    releaseBuild = resolve;
  });
  if (buildError) throw buildError;
  return 'built' as const;
});
const stopBrowserContainer = vi.fn(async () => {});
const ensureBrowserContainer = vi.fn(async () => {});
vi.mock('@postingwatch/fetcher/browser-container', () => ({
  buildBrowserImage: (onLine: (line: string) => void) => buildBrowserImage(onLine),
  stopBrowserContainer: () => stopBrowserContainer(),
  ensureBrowserContainer: () => ensureBrowserContainer(),
}));

const loadModule = () => import('#src/container-build.js');

/** Lets the in-flight build finish once it has started. */
async function finishBuild(): Promise<void> {
  await vi.waitFor(() => expect(releaseBuild).not.toBeNull());
  releaseBuild?.();
}

beforeEach(() => {
  vi.resetModules();
  checkContainerDeps.mockClear();
  stopBrowserContainer.mockClear();
  ensureBrowserContainer.mockReset().mockResolvedValue(undefined);
  checkContainerDeps.mockImplementation(async () => OK_CHECKS);
  buildBrowserImage.mockClear();
  getAgentPrompt.mockClear();
  fakeConfig.browserContainer = 'nvidia';
  buildLines = [];
  buildError = null;
  releaseBuild = null;
});

describe('refreshBrowserContainer', () => {
  it('reads off, with nothing checked, when the setting is off', async () => {
    fakeConfig.browserContainer = 'off';
    const mod = await loadModule();
    await mod.refreshBrowserContainer();
    expect(mod.getBrowserContainerStatus()).toMatchObject({
      mode: 'off',
      state: 'off',
      checks: [],
    });
    expect(checkContainerDeps).not.toHaveBeenCalled();
  });

  it('stops at a missing check with the agent prompt, and builds nothing', async () => {
    checkContainerDeps.mockImplementation(async () => MISSING_CHECKS);
    const mod = await loadModule();
    await mod.refreshBrowserContainer();
    expect(mod.getBrowserContainerStatus()).toMatchObject({
      mode: 'nvidia',
      state: 'missing',
      checks: MISSING_CHECKS,
      agentPrompt: 'the prompt',
      error: null,
    });
    expect(buildBrowserImage).not.toHaveBeenCalled();
  });

  it('goes checking, building, then ready, keeping the build lines', async () => {
    buildLines = ['#1 load', '#2 FROM nvidia-base'];
    const mod = await loadModule();
    const run = mod.refreshBrowserContainer();
    expect(mod.getBrowserContainerStatus().state).toBe('checking');
    await vi.waitFor(() => expect(mod.getBrowserContainerStatus().state).toBe('building'));
    const building = mod.getBrowserContainerStatus();
    expect(building.checks).toEqual(OK_CHECKS);
    expect(building.startedAt).toEqual(expect.any(Number));
    expect(building.log).toEqual(buildLines);
    await finishBuild();
    await run;
    const ready = mod.getBrowserContainerStatus();
    expect(ready).toMatchObject({ state: 'ready', agentPrompt: null, error: null });
    expect(ready.endedAt).toBeGreaterThanOrEqual(ready.startedAt ?? Infinity);
  });

  it('keeps only the last 200 build lines, oldest first', async () => {
    buildLines = Array.from({ length: 250 }, (_, i) => `line ${i}`);
    const mod = await loadModule();
    const run = mod.refreshBrowserContainer();
    await finishBuild();
    await run;
    const { log } = mod.getBrowserContainerStatus();
    expect(log).toHaveLength(200);
    expect(log[0]).toBe('line 50');
    expect(log.at(-1)).toBe('line 249');
  });

  it('reads failed with the error when the build fails', async () => {
    buildError = new Error('docker build exited with code 1: no space left on device');
    const mod = await loadModule();
    const run = mod.refreshBrowserContainer();
    await finishBuild();
    await run;
    const status = mod.getBrowserContainerStatus();
    expect(status.state).toBe('failed');
    expect(status.error).toContain('no space left on device');
    expect(status.endedAt).toEqual(expect.any(Number));
  });

  it('reads failed, not stuck checking, when the check itself throws', async () => {
    checkContainerDeps.mockImplementation(async () => {
      throw new Error('statfs blew up');
    });
    const mod = await loadModule();
    await mod.refreshBrowserContainer();
    expect(mod.getBrowserContainerStatus()).toMatchObject({
      state: 'failed',
      error: 'statfs blew up',
    });
  });

  it('shares one run between concurrent refreshes', async () => {
    const mod = await loadModule();
    const runs = [mod.refreshBrowserContainer(), mod.refreshBrowserContainer()];
    await finishBuild();
    await Promise.all(runs);
    expect(checkContainerDeps).toHaveBeenCalledTimes(1);
    expect(buildBrowserImage).toHaveBeenCalledTimes(1);
  });

  it('runs again for a mode changed while a run was in flight', async () => {
    const mod = await loadModule();
    const run = mod.refreshBrowserContainer();
    fakeConfig.browserContainer = 'amd';
    void mod.refreshBrowserContainer();
    await finishBuild();
    releaseBuild = null;
    await finishBuild();
    await run;
    expect(checkContainerDeps.mock.calls.map(([mode]) => mode)).toEqual(['nvidia', 'amd']);
    expect(mod.getBrowserContainerStatus()).toMatchObject({ mode: 'amd', state: 'ready' });
  });
});

describe('readBrowserContainerStatus', () => {
  it('starts a check for a mode nothing has run for yet, answering checking', async () => {
    const mod = await loadModule();
    expect(mod.readBrowserContainerStatus()).toMatchObject({ mode: 'nvidia', state: 'checking' });
    await vi.waitFor(() => expect(checkContainerDeps).toHaveBeenCalledTimes(1));
    expect(mod.readBrowserContainerStatus().state).not.toBe('off');
    expect(checkContainerDeps).toHaveBeenCalledTimes(1);
  });

  it('starts nothing again once a run has been for that mode', async () => {
    checkContainerDeps.mockImplementation(async () => MISSING_CHECKS);
    const mod = await loadModule();
    await mod.refreshBrowserContainer();
    expect(mod.readBrowserContainerStatus().state).toBe('missing');
    expect(checkContainerDeps).toHaveBeenCalledTimes(1);
  });

  it('starts nothing while the setting is off', async () => {
    fakeConfig.browserContainer = 'off';
    const mod = await loadModule();
    expect(mod.readBrowserContainerStatus()).toMatchObject({ mode: 'off', state: 'off' });
    expect(checkContainerDeps).not.toHaveBeenCalled();
  });
});

describe('startBrowserContainer', () => {
  it('starts the container through the fetcher and settles once it is up', async () => {
    const { startBrowserContainer } = await loadModule();
    await expect(startBrowserContainer()).resolves.toBeUndefined();
    expect(ensureBrowserContainer).toHaveBeenCalledTimes(1);
  });

  it('rejects with the reason the start failed', async () => {
    ensureBrowserContainer.mockRejectedValueOnce(new Error('neko did not answer /health'));
    const { startBrowserContainer } = await loadModule();
    await expect(startBrowserContainer()).rejects.toThrow('neko did not answer /health');
  });
});

describe('stopping with the API', () => {
  it('stops a container it started, even after a switch back to off', async () => {
    const { startBrowserContainer, stopBrowserContainerOnExit } = await loadModule();
    await startBrowserContainer();
    fakeConfig.browserContainer = 'off';
    await stopBrowserContainerOnExit();
    expect(stopBrowserContainer).toHaveBeenCalledTimes(1);
  });

  it('stops a container it ran, even after a switch back to off', async () => {
    const { refreshBrowserContainer, stopBrowserContainerOnExit } = await loadModule();
    const refresh = refreshBrowserContainer();
    await finishBuild();
    await refresh;
    fakeConfig.browserContainer = 'off';
    await stopBrowserContainerOnExit();
    expect(stopBrowserContainer).toHaveBeenCalledTimes(1);
  });

  it('stops one the setting has on, though no refresh ran', async () => {
    const { stopBrowserContainerOnExit } = await loadModule();
    await stopBrowserContainerOnExit();
    expect(stopBrowserContainer).toHaveBeenCalledTimes(1);
  });

  // The e2e suite's scratch APIs run with it off, beside the user's API and its container.
  it('leaves the container alone when it was never on in this process', async () => {
    fakeConfig.browserContainer = 'off';
    const { stopBrowserContainerOnExit } = await loadModule();
    await stopBrowserContainerOnExit();
    expect(stopBrowserContainer).not.toHaveBeenCalled();
  });

  it('lets the API exit even when the stop fails', async () => {
    stopBrowserContainer.mockRejectedValueOnce(new Error('daemon gone'));
    const { stopBrowserContainerOnExit } = await loadModule();
    await expect(stopBrowserContainerOnExit()).resolves.toBeUndefined();
    expect(stopBrowserContainer).toHaveBeenCalledTimes(1);
  });
});
