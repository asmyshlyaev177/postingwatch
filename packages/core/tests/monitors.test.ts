import { describe, it, expect } from 'vitest';
import { listMonitors, parseXrandrMonitors } from '#src/monitors.js';

// Real `xrandr --listmonitors` output from a 3-monitor Wayland/XWayland setup.
const XRANDR = `Monitors: 3
 0: +*eDP-1 1920/344x1080/194+1920+188  eDP-1
 1: +DP-9 1920/527x1080/296+3840+0  DP-9
 2: +HDMI-A-1 1920/597x1080/336+0+367  HDMI-A-1`;

describe('parseXrandrMonitors', () => {
  const monitors = parseXrandrMonitors(XRANDR);

  it('parses every monitor line with geometry and connector name', () => {
    expect(monitors).toHaveLength(3);
    expect(monitors.map((m) => m.name)).toEqual(['eDP-1', 'DP-9', 'HDMI-A-1']);
  });

  it('extracts width/height and the +X+Y screen offset (physical mm ignored)', () => {
    const hdmi = monitors.find((m) => m.name === 'HDMI-A-1')!;
    expect(hdmi).toMatchObject({ index: 2, x: 0, y: 367, width: 1920, height: 1080 });
    const dp = monitors.find((m) => m.name === 'DP-9')!;
    expect(dp).toMatchObject({ index: 1, x: 3840, y: 0 });
    // The primary (starred) monitor's `*` must not leak into the name.
    const edp = monitors.find((m) => m.name === 'eDP-1')!;
    expect(edp).toMatchObject({ index: 0, x: 1920, y: 188 });
  });

  it('ignores the header and any malformed lines', () => {
    expect(parseXrandrMonitors('Monitors: 0')).toEqual([]);
    expect(parseXrandrMonitors('garbage\n\n')).toEqual([]);
  });
});

describe('listMonitors', () => {
  const x11 = { platform: 'linux' as const, env: { DISPLAY: ':0' }, runXrandr: () => XRANDR };

  it('names what xrandr lists, with nothing to explain', () => {
    const list = listMonitors(x11);
    expect(list.monitors.map((m) => m.name)).toEqual(['eDP-1', 'DP-9', 'HDMI-A-1']);
    expect(list.note).toBeNull();
  });

  // The fetcher returns before it reads SEARCH_MONITOR under Hyprland, so the names are a
  // reference only and the reader must be told.
  it('still lists them under Hyprland, saying the setting does nothing there', () => {
    const list = listMonitors({ ...x11, env: { DISPLAY: ':0', HYPRLAND_INSTANCE_SIGNATURE: 'x' } });
    expect(list.monitors).toHaveLength(3);
    expect(list.note).toMatch(/Hyprland/);
  });

  it('says why there is nothing to pick: no X server, no xrandr, another OS', () => {
    expect(listMonitors({ ...x11, env: {} })).toEqual({
      monitors: [],
      note: expect.stringMatching(/DISPLAY/) as string,
    });
    const missing = () => {
      throw new Error('spawn xrandr ENOENT');
    };
    expect(listMonitors({ ...x11, runXrandr: missing }).note).toMatch(/xrandr is not installed/);
    expect(listMonitors({ ...x11, runXrandr: () => 'Monitors: 0' }).note).toMatch(/no monitor/);
    for (const platform of ['win32', 'darwin'] as const) {
      const list = listMonitors({ ...x11, platform });
      expect(list.monitors).toEqual([]);
      expect(list.note).toMatch(/Windows and macOS/);
    }
  });
});
