import { describe, it, expect } from 'vitest';
import type { SecretKey, SettingsView } from '#src/api.js';
import { toSettingsUpdate, type Draft } from '#src/hooks/useSettingsDraft.js';

// Only the fields these tests touch; the function reads no others.
const BASE = {
  maxAgeDays: 7,
  keywords: ['react', 'typescript'],
  humanInput: false,
  openrouterUrl: 'https://openrouter.ai/api',
  openrouterApiKey: '',
  telegramBotToken: '',
  smtpPass: '',
  secretsSet: { openrouterApiKey: true, telegramBotToken: true, smtpPass: false },
} as unknown as SettingsView;

const draftOf = (edits: Partial<Draft> = {}): Draft => ({ ...BASE, ...edits });
const update = (edits: Partial<Draft>, dirty: SecretKey[] = []) =>
  toSettingsUpdate(draftOf(edits), BASE, new Set(dirty));

describe('toSettingsUpdate', () => {
  it('sends nothing for a draft that matches the base, not even the view-only secretsSet', () => {
    expect(update({})).toEqual({});
  });

  it('sends only the fields that differ from the base', () => {
    expect(update({ maxAgeDays: 14, humanInput: true })).toEqual({
      maxAgeDays: 14,
      humanInput: true,
    });
  });

  it('leaves out an array equal by content, and sends a reordered or edited one', () => {
    expect(update({ keywords: ['react', 'typescript'] })).toEqual({});
    expect(update({ keywords: ['typescript', 'react'] })).toEqual({
      keywords: ['typescript', 'react'],
    });
    expect(update({ keywords: ['react'] })).toEqual({ keywords: ['react'] });
  });

  it('leaves out an untouched secret and sends a typed one, even typed back to blank', () => {
    expect(update({ openrouterUrl: 'https://other.example/api' })).toEqual({
      openrouterUrl: 'https://other.example/api',
    });
    expect(update({ openrouterApiKey: 'sk-new' }, ['openrouterApiKey'])).toEqual({
      openrouterApiKey: 'sk-new',
    });
    expect(update({}, ['smtpPass'])).toEqual({ smtpPass: '' });
  });

  it('never sends secretsSet, whatever the draft holds', () => {
    const draft = { ...draftOf(), secretsSet: { openrouterApiKey: false } } as Draft;
    expect(toSettingsUpdate(draft, BASE, new Set())).not.toHaveProperty('secretsSet');
  });
});
