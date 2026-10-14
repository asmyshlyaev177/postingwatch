import { describe, it, expect, vi } from 'vitest';
import {
  descriptionMarkdown,
  extractDescription,
  extractProseBlock,
  htmlToText,
} from '#src/handlers/detail-page.js';
import { markdownToText } from '@postingwatch/core/markdown';
import { waitForStableText, waitForDetailContentDefault } from '#src/handlers/wait-content.js';
import { computeSimhash, hammingDistance } from '@postingwatch/core/simhash';
import { domTimeline } from '#tests/fake-dom.js';

// Minified markup ships no whitespace between tags, so cheerio's .text() used to
// fuse words across block boundaries ("decisions.Mentor"), which broke the
// whitespace tokenizer in simhash and fed the LLM gates junk compounds.
describe('block-aware text extraction', () => {
  it('does not glue words across block boundaries in minified markup', () => {
    const html =
      '<div class="parsedHtml__content--x1">' +
      '<p>Location: Remote Work</p><p>Type: 6+ Month Contract</p>' +
      '<h2>Key Responsibilities</h2>' +
      '<ul><li>Contribute to technical design decisions.</li>' +
      '<li>Mentor junior developers and promote engineering best practices.</li></ul>' +
      '</div>';

    const md = extractDescription(html, ['[class*="parsedHtml__content"]'])!;
    const txt = markdownToText(md);

    expect(txt).toContain('Remote Work\nType: 6+ Month Contract');
    expect(txt).toContain('decisions.\nMentor junior developers');
    expect(txt).not.toMatch(/[a-z][A-Z]/);
    expect(md).toContain(
      '## Key Responsibilities\n\n-   Contribute to technical design decisions.',
    );
  });

  it('separates blocks in JSON-LD description HTML', () => {
    expect(htmlToText('<p>Full Time</p><p>On-site</p><ul><li>a</li><li>b</li></ul>')).toBe(
      'Full Time\nOn-site\na\nb',
    );
  });

  it('still collapses whitespace and drops script/style', () => {
    expect(htmlToText('<div>a\n\n  b</div><script>var x=1</script><style>.c{}</style>')).toBe(
      'a b',
    );
  });

  it('handles <br> as a boundary', () => {
    expect(htmlToText('<p>Line one<br>Line two</p>')).toBe('Line one\nLine two');
  });

  it('leaves inline markup unspaced', () => {
    expect(htmlToText('<p>a <strong>bold</strong>ed word</p>')).toBe('a bolded word');
  });

  it('returns null when no selector yields enough text', () => {
    expect(extractDescription('<div class="x">short</div>', ['.x'])).toBeNull();
  });

  // The regression this was built for: the same job on two boards, where one
  // board's markup was minified. Ungluing brings the fingerprints together.
  it('keeps simhash of the same job aligned across glued/spaced markup', () => {
    const body =
      '<p>Position Overview</p><p>We are seeking a highly experienced Senior Full Stack ' +
      'Web Developer with strong expertise in modern web application development.</p>' +
      '<ul><li>Design, develop, test, and maintain scalable web applications.</li>' +
      '<li>Mentor junior developers and promote engineering best practices.</li></ul>';
    const spaced = body.replace(/></g, '>\n<');

    const a = computeSimhash(htmlToText(body));
    const b = computeSimhash(htmlToText(spaced));
    expect(hammingDistance(a, b)).toBe(0);
  });
});

describe('waitForStableText', () => {
  const gate = (lens: number[], opts = {}) => {
    const evaluate = vi.fn<(expr: string) => Promise<unknown>>();
    for (const l of lens) evaluate.mockResolvedValueOnce(l);
    evaluate.mockResolvedValue(lens.at(-1));
    return { evaluate, run: waitForStableText(['main'], { pollMs: 1, ...opts }) };
  };

  it('returns once the text length stops changing', async () => {
    const { evaluate, run } = gate([500, 900, 1200, 1200, 1200]);
    await run(evaluate);
    expect(evaluate).toHaveBeenCalledTimes(5);
  });

  it('keeps waiting while content is still growing', async () => {
    const { evaluate, run } = gate([300, 300, 700, 700, 700]);
    await run(evaluate);
    // Must not settle on the first pair — growth resets the counter.
    expect(evaluate).toHaveBeenCalledTimes(5);
  });

  it('ignores readings below minChars so empty chrome does not count as stable', async () => {
    const { evaluate, run } = gate([10, 10, 10], { timeoutMs: 30 });
    await run(evaluate);
    expect(evaluate.mock.calls.length).toBeGreaterThan(3);
  });

  it('gives up at the deadline instead of throwing', async () => {
    const evaluate = vi.fn().mockImplementation(() => Promise.resolve(Math.random() * 1e6 + 1e6));
    await expect(
      waitForStableText(['main'], { pollMs: 1, timeoutMs: 30 })(evaluate),
    ).resolves.toBeUndefined();
  });

  // arc.dev, 2026-09-23: the shell's <body> held 13k chars of inline script text
  // for the ~1.5 s before the posting rendered. Reading <body> in place of the
  // missing container settled on "Loading..." for 31 of 42 postings.
  it('waits for a listed container that has not rendered, however long <body> is', async () => {
    const shell = { body: 13_210 };
    const posting = { body: 21_221, '#tab-job-details': 5_022 };
    const evaluate = domTimeline([shell, shell, shell, shell, posting]);
    await waitForStableText(['#tab-job-details'], { pollMs: 1 })(evaluate);
    // Four shell polls, then three equal readings of the posting.
    expect(evaluate).toHaveBeenCalledTimes(7);
  });

  it('keeps <body> as the last resort of the default gate only', async () => {
    const evaluate = domTimeline([{ body: 1_000 }]);
    await waitForDetailContentDefault(evaluate);
    expect(evaluate).toHaveBeenCalledTimes(3);
  });
});

describe('extractProseBlock', () => {
  const prose =
    'We are looking for a senior frontend engineer to own our merchant portal. ' +
    'You will build React interfaces, integrate REST APIs and write the tests. '.repeat(6);

  it('prefers the posting over a shorter cookie-consent notice', () => {
    const html =
      '<body><div id="cookie">Necessary cookies are absolutely essential for the website ' +
      'to function properly. This category only includes cookies that ensure basic ' +
      'functionality and security features of the website, and we store no personal data.</div>' +
      `<div id="posting">${prose}</div></body>`;

    const got = extractProseBlock(html)!;
    expect(got).toContain('merchant portal');
    expect(got).not.toContain('cookies');
  });

  it('returns the tightest wrapper, not the page shell around it', () => {
    const html = `<body><div id="page"><div id="main"><div id="body">${prose}</div></div></div></body>`;
    expect(extractProseBlock(html)).toBe(extractProseBlock(`<body><div>${prose}</div></body>`));
  });

  it('refuses a link-heavy listing page so it is never fingerprinted as a posting', () => {
    const links = Array.from(
      { length: 40 },
      (_, i) => `<a href="/job/${i}">Senior Frontend Engineer at Company Number ${i}</a>`,
    ).join(' ');
    expect(extractProseBlock(`<body><div>${links}</div></body>`)).toBeNull();
  });

  it('returns null when the page carries no prose at all', () => {
    expect(extractProseBlock('<body><div>Careers</div></body>')).toBeNull();
    expect(extractProseBlock('')).toBeNull();
  });
});

// LinkedIn's JSON-LD holds HTML-escaped HTML, so one decode pass yields text
// still carrying literal tags — "law.<br><br>If" is a single simhash token.
describe('htmlToText on escaped-HTML descriptions', () => {
  const escaped =
    'We are hiring.&lt;br&gt;&lt;br&gt;&lt;strong&gt;A Day in the Life&lt;/strong&gt;' +
    '&lt;ul&gt;&lt;li&gt;Design the front-end architecture.&lt;/li&gt;' +
    '&lt;li&gt;Mentor junior engineers.&lt;/li&gt;&lt;/ul&gt;';

  it('strips tags that survive the first decode', () => {
    const txt = htmlToText(escaped);
    expect(txt).not.toContain('<br>');
    expect(txt).not.toContain('<strong>');
    expect(txt).toContain('A Day in the Life');
  });

  it('keeps block boundaries apart once the tags are gone', () => {
    expect(htmlToText(escaped)).toContain('architecture.\nMentor junior engineers.');
  });

  it('writes the markup the second decode found as markdown', () => {
    expect(descriptionMarkdown(escaped)).toContain(
      '**A Day in the Life**\n\n-   Design the front-end architecture.\n-   Mentor junior engineers.',
    );
  });

  it('leaves prose containing a bare angle bracket alone', () => {
    expect(htmlToText('<p>Ship when p95 &lt; 300ms and error rate &lt; 1%.</p>')).toBe(
      'Ship when p95 < 300ms and error rate < 1%.',
    );
  });
});

// remotejobs.org, djinni and the Phenom career sites put text in the JSON-LD, most of it
// markdown. Read as HTML, its line breaks folded into spaces: one paragraph in the dashboard.
describe('descriptionMarkdown on plain-text descriptions', () => {
  it('keeps a line break inside a paragraph as a line break', () => {
    expect(descriptionMarkdown('Department\nTechnology\n\nReports To\nEcommerce Lead')).toBe(
      'Department  \nTechnology\n\nReports To  \nEcommerce Lead',
    );
  });

  it('reads "- " and "* " items as lists and "## " as a heading', () => {
    const md = descriptionMarkdown(
      '## About\n\nThe role:\n- Ship features\n\n- Review code\n\nPerks\n* Remote\n* Equity',
    );

    expect(markdownToText(md)).toBe(
      'About\nThe role:\nShip features\nReview code\nPerks\nRemote\nEquity',
    );
    expect(md).toMatch(/^## About$/m);
    expect(md.match(/^[-*+] +\S/gm)).toHaveLength(4);
  });

  it('decodes an entity once', () => {
    expect(descriptionMarkdown('Research &amp; Development\nTeam')).toBe(
      'Research & Development  \nTeam',
    );
  });

  it('keeps link text only and drops images, as for HTML', () => {
    expect(
      descriptionMarkdown(
        'Apply at [our site](https://track.test/r)\n![logo](https://cdn.test/logo.png)',
      ),
    ).toBe('Apply at our site');
  });
});
