import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

type Rgb = [number, number, number];

const hslToRgb = (h: number, s: number, l: number): Rgb => {
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return [channel(0), channel(8), channel(4)];
};

/** A colour at `alpha` over another, as the browser composites `bg-muted/80`. */
const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb =>
  fg.map((c, i) => c * alpha + bg[i]! * (1 - alpha)) as Rgb;

const luminance = (rgb: Rgb): number => {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};

const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

// The tokens as index.css declares them, `--name: <hue> <saturation>% <lightness>%`.
const css = readFileSync(fileURLToPath(new URL('../src/index.css', import.meta.url)), 'utf8');
const TOKENS: Record<string, Rgb> = Object.fromEntries(
  [...css.matchAll(/--([\w-]+):\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%;/g)].map(([, name, h, s, l]) => [
    name,
    hslToRgb(Number(h), Number(s) / 100, Number(l) / 100),
  ]),
);
const token = (name: string): Rgb => {
  const rgb = TOKENS[name];
  if (!rgb) throw new Error(`index.css declares no --${name}`);
  return rgb;
};

// Every surface a list row's text sits on, from the classes in JobsPage.tsx.
const SURFACES: Record<string, Rgb> = {
  'the page': token('background'),
  'the sticky header (bg-muted/80)': over(token('muted'), 0.8, token('background')),
  'a hovered row (bg-muted/40)': over(token('muted'), 0.4, token('background')),
  'a new row (bg-primary/5)': over(token('primary'), 0.05, token('background')),
};
const TEXT = ['foreground', 'muted-foreground', 'primary', 'link-visited'];
// Text set on a solid fill: the tabs, the red site-health button, the status badges.
const FILLS = [
  ['primary-foreground', 'primary'],
  ['destructive-foreground', 'destructive'],
  ['secondary-foreground', 'secondary'],
];

// AA asks 4.5:1 below 18px, and the list's text is 10-12px. Lighthouse measured the
// shadcn defaults at 4.42 on the header, 4.43 on a new row and 3.59 on the red badge.
const AA = 4.5;

describe('text on the list clears WCAG AA', () => {
  it.each(TEXT)('%s, on every surface a row paints', (text) => {
    for (const [surface, rgb] of Object.entries(SURFACES)) {
      expect.soft(contrast(token(text), rgb), `${text} on ${surface}`).toBeGreaterThanOrEqual(AA);
    }
  });

  it.each(FILLS)('%s, on its %s fill', (text, fill) => {
    expect(contrast(token(text!), token(fill!))).toBeGreaterThanOrEqual(AA);
  });
});
