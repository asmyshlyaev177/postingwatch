import { describe, it, expect } from 'vitest';
import { parseBotBypassMode } from '#src/config.js';

describe('parseBotBypassMode', () => {
  it('defaults to manual when the variable is unset or blank', () => {
    expect(parseBotBypassMode(undefined)).toBe('manual');
    expect(parseBotBypassMode('')).toBe('manual');
  });

  it('accepts both modes, case- and whitespace-insensitively', () => {
    expect(parseBotBypassMode('off')).toBe('off');
    expect(parseBotBypassMode('manual')).toBe('manual');
    expect(parseBotBypassMode(' Manual ')).toBe('manual');
    expect(parseBotBypassMode('OFF')).toBe('off');
  });

  it('accepts auto, which now clicks the widget through SeleniumBase', () => {
    // The name is reused: the old `auto` drove a vision model and the real OS
    // cursor at the Turnstile checkbox, and that one is gone for good.
    expect(parseBotBypassMode('auto')).toBe('auto');
    expect(parseBotBypassMode(' AUTO ')).toBe('auto');
  });

  it('falls back to the default on a typo', () => {
    expect(parseBotBypassMode('manaul')).toBe('manual');
    expect(parseBotBypassMode('automatic')).toBe('manual');
  });
});
