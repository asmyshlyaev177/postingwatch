import { describe, it, expect } from 'vitest';
import { parseWorkArea } from '#src/console-monitor.js';

const line = (value: unknown): string => `${JSON.stringify(value)}\r\n`;

describe('parseWorkArea', () => {
  it('reads the work area the helper prints for the monitor showing the console', () => {
    const area = { device: '\\\\.\\DISPLAY2', x: 1280, y: 0, width: 1280, height: 752 };
    expect(parseWorkArea(line(area))).toEqual(area);
  });

  it('keeps a monitor left of or above the primary one, where coordinates are negative', () => {
    const area = { device: '\\\\.\\DISPLAY3', x: -1920, y: -200, width: 1920, height: 1040 };
    expect(parseWorkArea(line(area))).toEqual(area);
  });

  it('is null when no window shows the console, which the helper reports by printing nothing', () => {
    expect(parseWorkArea('')).toBeNull();
    expect(parseWorkArea('\r\n')).toBeNull();
  });

  it('is null for anything that is not a whole, non-empty rectangle', () => {
    const outputs = [
      'Add-Type : Cannot add type.',
      line(null),
      line([]),
      line({ device: 'd', x: 0, y: 0 }),
      line({ device: 'd', x: 0, y: 0, width: 0, height: 752 }),
      line({ device: 'd', x: '0', y: 0, width: 1280, height: 752 }),
      line({ device: 'd', x: 0.5, y: 0, width: 1280, height: 752 }),
    ];
    for (const output of outputs) expect(parseWorkArea(output)).toBeNull();
  });
});
