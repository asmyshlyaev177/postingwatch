// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageExtractor } from '#src/page-extractor.js';

afterEach(() => {
  document.body.innerHTML = '';
});

const textOf = (html: string, stripChrome = true): string => {
  document.body.innerHTML = html;
  return pageExtractor('body', null, stripChrome, 10_000).text;
};

describe('the page text', () => {
  it('keeps a line per block, and inline markup inside its line', () => {
    expect(
      textOf(
        '<main><h1>Frontend Engineer</h1><p>Build the <b>checkout</b>.</p>' +
          '<ul><li>React</li><li>TypeScript</li></ul><p>Line one<br>Line two</p></main>',
      ),
    ).toBe('Frontend Engineer\nBuild the checkout.\nReact\nTypeScript\nLine one\nLine two');
  });

  it("folds the source's own whitespace into single spaces", () => {
    expect(textOf('<div>\n  <p>a\n\n   b</p>   \n  <div><div><p>c</p></div></div>\n</div>')).toBe(
      'a b\nc',
    );
  });

  it('still leaves out the chrome of a detail page', () => {
    expect(
      textOf('<nav>Jobs Companies</nav><main><p>The posting</p></main><footer>©</footer>'),
    ).toBe('The posting');
  });

  it('returns the markup the handlers parse untouched', () => {
    document.body.innerHTML = '<p>Line one<br>Line two</p>';
    expect(pageExtractor('body', null, true, 10_000).html).toBe('<p>Line one<br>Line two</p>');
  });
});

// The function is injected as its own source. tsx compiles with esbuild's keepNames, which
// wraps a named inner function in __name(), a helper the page does not define: every page
// would come back empty. Vitest's transform does not do this, so ask tsx itself.
describe('the injected source', () => {
  it('calls no helper the page lacks', () => {
    const source = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        "const { pageExtractor } = await import('./src/page-extractor.ts'); process.stdout.write(pageExtractor.toString());",
      ],
      // A string, not new URL(): under happy-dom, URL is happy-dom's, which Node refuses.
      { cwd: path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), encoding: 'utf8' },
    );
    expect(source).toContain('function pageExtractor');
    expect(source).not.toContain('__name');
  });
});
