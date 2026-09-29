// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectPageSignals } from '#src/anti-bot/bot-bypass.js';

afterEach(() => {
  document.body.innerHTML = '';
  document.title = '';
});

describe('the signals a page gives the bot verdict', () => {
  it('reads the title, the text and a line per framed page, path included', () => {
    document.title = 'Just a moment...';
    // srcdoc, so happy-dom renders the frame in place rather than fetching its src.
    document.body.innerHTML =
      '<h1>Verify you are human</h1><p>This   takes a few seconds.</p>' +
      '<iframe srcdoc="" src="https://challenges.cloudflare.com/turnstile/if/ov2"></iframe>' +
      '<iframe srcdoc="" src="about:blank"></iframe><iframe srcdoc=""></iframe>';

    const signals = collectPageSignals();

    expect(signals.title).toBe('Just a moment...');
    expect(signals.text.split('\n')).toEqual([
      expect.stringMatching(/^Verify you are human\s?This takes a few seconds\.$/),
      '[iframe challenges.cloudflare.com/turnstile/if/ov2]',
    ]);
    expect(signals.url).toBe(location.href);
  });

  it('reports status 0 when the page keeps no navigation entry', () => {
    expect(collectPageSignals().status).toBe(0);
  });
});

// Injected as its own source, like pageExtractor: tsx compiles with esbuild's keepNames,
// which wraps a named inner function in __name(), a helper the page does not define.
describe('the injected source', () => {
  it('calls no helper the page lacks', () => {
    const source = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        "const { collectPageSignals } = await import('./src/anti-bot/bot-bypass.ts'); process.stdout.write(collectPageSignals.toString());",
      ],
      { cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), encoding: 'utf8' },
    );
    expect(source).toContain('function collectPageSignals');
    expect(source).not.toContain('__name');
  });
});
