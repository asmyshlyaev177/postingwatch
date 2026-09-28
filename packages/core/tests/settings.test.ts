import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { parse as parseJsonc } from 'jsonc-parser';

// Set before config.ts is imported, so the module reads throwaway files and no
// test can touch the real ones. Hoisted code runs before the imports above are
// initialized, so the paths are built from `process` alone.
const files = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/jobbot-settings-${process.pid}`;
  process.env.ENV_FILE = `${dir}/.env`;
  process.env.SETTINGS_FILE = `${dir}/settings.jsonc`;
  return { dir, env: `${dir}/.env`, settings: `${dir}/settings.jsonc` };
});

vi.mock('#src/debug.js', () => ({ log: vi.fn(), logEvent: vi.fn() }));
vi.mock('#src/ollama.js', () => ({ resetLlmConn: vi.fn() }));

const { config } = await import('#src/config.js');
const { readSettings, writeSettings } = await import('#src/settings.js');

const read = (): Record<string, unknown> =>
  parseJsonc(fs.readFileSync(files.settings, 'utf8')) as Record<string, unknown>;

beforeEach(() => {
  fs.mkdirSync(path.dirname(files.settings), { recursive: true });
  fs.rmSync(files.settings, { force: true });
});

describe('writeSettings', () => {
  it('persists to the file and applies to the running config', () => {
    const view = writeSettings({ maxAgeDays: 21, keywords: ['go', ' rust '], humanInput: true });

    expect(config.maxAgeDays).toBe(21);
    expect(config.keywords).toEqual(['go', 'rust']);
    expect(config.humanInput).toBe(true);
    expect(view.maxAgeDays).toBe(21);

    const saved = read();
    expect(saved.MAX_AGE_DAYS).toBe(21);
    expect(saved.KEYWORDS).toEqual(['go', 'rust']);
    expect(saved.HUMAN_INPUT).toBe(true);
  });

  it('seeds every key with a comment on the first save', () => {
    writeSettings({ maxAgeDays: 4 });
    const text = fs.readFileSync(files.settings, 'utf8');

    expect(text).toContain('// Ignore postings older than');
    expect(Object.keys(read())).toContain('MERGED_PROMPT');
    expect(read().WORK_TYPES).toEqual(config.workTypes);
  });

  it('keeps the comments and any hand-added key when it edits one value', () => {
    writeSettings({ maxAgeDays: 4 });
    const withExtra = fs
      .readFileSync(files.settings, 'utf8')
      .replace('{\n', '{\n  // mine\n  "SCRAPE_WORKERS": 9,\n');
    fs.writeFileSync(files.settings, withExtra);

    writeSettings({ maxAgeDays: 30 });
    const text = fs.readFileSync(files.settings, 'utf8');

    expect(read().MAX_AGE_DAYS).toBe(30);
    expect(read().SCRAPE_WORKERS).toBe(9);
    expect(text).toContain('// mine');
    expect(text).toContain('// Ignore postings older than');
  });

  it('stores a prompt holding backticks and newlines, which .env could not quote', () => {
    const prompt = 'Answer in ```json\nfences``` and keep "quotes" plus a # hash.';
    writeSettings({ mergedPrompt: prompt });

    expect(read().MERGED_PROMPT).toEqual(prompt.split('\n'));
    expect(config.mergedPrompt).toBe(prompt);
  });

  // The model-down dialog sends the reader here to swap the model, then to Run.
  it('switches the AI model without a restart', async () => {
    const { resetLlmConn } = await import('#src/ollama.js');
    const view = writeSettings({ openrouterPaidModel: 'deepseek/deepseek-v4-flash' });

    expect(view.openrouterPaidModel).toBe('deepseek/deepseek-v4-flash');
    expect(config.openrouter.paidModel).toBe('deepseek/deepseek-v4-flash');
    expect(read().OPENROUTER_PAID_MODEL).toBe('deepseek/deepseek-v4-flash');
    expect(resetLlmConn).toHaveBeenCalled();
  });

  it('keeps a secret the update leaves out, and stores one it sends', () => {
    writeSettings({ openrouterApiKey: 'sk-first' });
    expect(config.openrouter.apiKey).toBe('sk-first');

    writeSettings({ maxAgeDays: 5 });
    expect(config.openrouter.apiKey).toBe('sk-first');
    expect(read().OPENROUTER_API_KEY).toBe('sk-first');

    writeSettings({ openrouterApiKey: 'sk-second' });
    expect(config.openrouter.apiKey).toBe('sk-second');
  });

  it('never returns a secret, only whether one is stored', () => {
    const view = writeSettings({ openrouterApiKey: 'sk-secret', telegramBotToken: '' });
    expect(view.openrouterApiKey).toBe('');
    expect(view.secretsSet.openrouterApiKey).toBe(true);
    expect(view.secretsSet.telegramBotToken).toBe(false);
    expect(JSON.stringify(view)).not.toContain('sk-secret');
  });

  it('switches a channel off without discarding its credentials', () => {
    writeSettings({ telegramEnabled: true, telegramBotToken: '123:abc', telegramChatId: '7' });
    expect(config.telegram.enabled).toBe(true);

    writeSettings({ telegramEnabled: false });
    expect(config.telegram.enabled).toBe(false);
    expect(config.telegram.botToken).toBe('123:abc');
    expect(readSettings().secretsSet.telegramBotToken).toBe(true);
  });

  it('stores the ghost switch and applies it live, off by default', () => {
    expect(readSettings().ghostAsDropped).toBe(false);
    const view = writeSettings({ ghostAsDropped: true });

    expect(config.ghostAsDropped).toBe(true);
    expect(view.ghostAsDropped).toBe(true);
    expect(read().GHOST_AS_DROPPED).toBe(true);

    writeSettings({ ghostAsDropped: false });
    expect(config.ghostAsDropped).toBe(false);
  });

  it('rejects a value the schema does not allow, leaving the file alone', () => {
    writeSettings({ maxAgeDays: 7 });
    const before = fs.readFileSync(files.settings, 'utf8');

    expect(() => writeSettings({ maxAgeDays: -1 })).toThrow();
    expect(() => writeSettings({ smtpPort: 99_999 })).toThrow();
    expect(fs.readFileSync(files.settings, 'utf8')).toBe(before);
    expect(config.maxAgeDays).toBe(7);
  });
});

describe('a multi-line prompt', () => {
  const PROMPT = [
    'You are a job-posting analyst.',
    '',
    'Output exactly this shape:',
    '{"isJob": true|false}',
    'Return ONLY the JSON object.',
  ].join('\n');

  it('keeps its newlines in the file instead of one escaped run', () => {
    writeSettings({ mergedPrompt: PROMPT });
    const text = fs.readFileSync(files.settings, 'utf8');

    expect(read().MERGED_PROMPT).toEqual(PROMPT.split('\n'));
    expect(text).toContain('"Return ONLY the JSON object."');
    expect(text).not.toContain('\\n');
  });

  it('reads back as the same string the form sent', () => {
    writeSettings({ mergedPrompt: PROMPT });
    expect(config.mergedPrompt).toBe(PROMPT);
    expect(readSettings().mergedPrompt).toBe(PROMPT);
  });

  it('survives a round trip that edits something else', () => {
    writeSettings({ mergedPrompt: PROMPT });
    writeSettings({ maxAgeDays: 6 });
    expect(config.mergedPrompt).toBe(PROMPT);
  });

  it('stays a plain string while it has only one line', () => {
    writeSettings({ mergedPrompt: 'one line only' });
    expect(read().MERGED_PROMPT).toBe('one line only');
    expect(config.mergedPrompt).toBe('one line only');
  });

  // The lists next to it are comma-joined; only prose splits on newlines.
  it('does not change how a list is stored', () => {
    writeSettings({ keywords: ['react', 'vue'] });
    expect(read().KEYWORDS).toEqual(['react', 'vue']);
    expect(config.keywords).toEqual(['react', 'vue']);
  });
});
