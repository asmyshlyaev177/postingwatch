import { describe, it, expect } from 'vitest';
import { genericHandler } from '#src/handlers/generic.js';

const parse = (html: string, pageUrl?: string) => genericHandler.parseListPageLinks!(html, pageUrl);

// Regression: a relative href is not a URL isSpecificJobUrl can parse, so a
// board serving in-house detail pages read as zero job links on every run —
// the failure mode site-health.ts calls "handler likely broken".
describe('genericHandler.parseListPageLinks', () => {
  const list = `<a href="/cmszsx6t111660428kbwvxi5ghe0-remote-frontend-engineer">job</a>
                <a href="jobs/149527-fullstack">relative-no-slash</a>
                <a href="https://jobicy.com/jobs/151415-full-stack-engineer">absolute</a>
                <a href="/remote-react-jobs">category</a>
                <a href="/blog">nav</a>
                <a href="mailto:hi@example.com">mail</a>`;

  it('resolves relative job hrefs against the landed page URL', () => {
    expect(parse(list, 'https://www.example.com/')).toEqual([
      'https://www.example.com/cmszsx6t111660428kbwvxi5ghe0-remote-frontend-engineer',
      'https://www.example.com/jobs/149527-fullstack',
      'https://jobicy.com/jobs/151415-full-stack-engineer',
    ]);
  });

  it('keeps digit-free nav and category paths out', () => {
    const links = parse(list, 'https://www.example.com/');
    expect(links).not.toContain('https://www.example.com/remote-react-jobs');
    expect(links).not.toContain('https://www.example.com/blog');
  });

  it('resolves against the landed path, not the origin', () => {
    expect(
      parse('<a href="151415-full-stack">j</a>', 'https://www.example.com/jobs/page-2'),
    ).toEqual(['https://www.example.com/jobs/151415-full-stack']);
  });

  it('still parses absolute hrefs with no page URL', () => {
    expect(parse(list)).toEqual(['https://jobicy.com/jobs/151415-full-stack-engineer']);
  });

  it('ignores non-http schemes', () => {
    expect(parse('<a href="mailto:a1234@x.com">m</a>', 'https://x.com/')).toEqual([]);
  });
});
