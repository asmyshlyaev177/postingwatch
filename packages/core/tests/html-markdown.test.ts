import { describe, it, expect } from 'vitest';
import { htmlToMarkdown } from '#src/html-markdown.js';

describe('htmlToMarkdown', () => {
  it('keeps headings, paragraphs, lists and emphasis', () => {
    const html =
      '<p>Location: Remote</p><h2>Key Responsibilities</h2>' +
      '<ul><li>Contribute to <b>design</b> decisions.</li><li>Mentor juniors.</li></ul>' +
      '<ol><li>One</li><li>Two</li></ol>';
    expect(htmlToMarkdown(html)).toBe(
      [
        'Location: Remote',
        '',
        '## Key Responsibilities',
        '',
        '-   Contribute to **design** decisions.',
        '-   Mentor juniors.',
        '',
        '1.  One',
        '2.  Two',
      ].join('\n'),
    );
  });

  it('keeps a line break inside a paragraph', () => {
    expect(htmlToMarkdown('<p>Line one<br>Line two</p>')).toBe('Line one  \nLine two');
  });

  it('keeps a link as its text and drops images and scripts', () => {
    expect(
      htmlToMarkdown(
        '<p>Mentor <a href="https://x.test/a?utm=1">juniors</a>.</p>' +
          '<img src="https://cdn.test/logo.png" alt="logo"><script>var x = 1</script>',
      ),
    ).toBe('Mentor juniors.');
  });

  // Every button in the fetcher's saved pages is the page's own: Apply, Save, Show more.
  it('drops a button, which is the page and never the posting', () => {
    expect(
      htmlToMarkdown(
        '<p>Build it.</p><button type="button"><span>…</span><span>more</span></button>',
      ),
    ).toBe('Build it.');
  });

  it('escapes what would otherwise read as markdown', () => {
    expect(htmlToMarkdown('<p>snake_case and * stars</p>')).toBe('snake\\_case and \\* stars');
  });
});

// A marker only marks text: against a line break, a blank line or a block's edge, a CommonMark
// parser shows it as asterisks. Each shape here came out of a posting stored on 2026-09-25.
describe('htmlToMarkdown, for emphasis around breaks and blocks', () => {
  it('closes bold before the breaks it wraps, as LinkedIn writes a heading', () => {
    expect(
      htmlToMarkdown('<p><strong>See yourself in our team:<br><br></strong>You will join us.</p>'),
    ).toBe('**See yourself in our team:**  \n  \nYou will join us.');
  });

  it('opens emphasis after a break it starts with', () => {
    expect(htmlToMarkdown('<p>Grow the pipeline.<em><br>Enablement</em></p>')).toBe(
      'Grow the pipeline.  \n*Enablement*',
    );
  });

  it('marks each line of bold that spans a break', () => {
    expect(htmlToMarkdown('<p><strong>Line one<br>Line two</strong></p>')).toBe(
      '**Line one**  \n**Line two**',
    );
  });

  it('marks a paragraph inside bold, and leaves a heading inside it as a heading', () => {
    expect(htmlToMarkdown('<strong><p>Responsibilities</p></strong><p>Lead it.</p>')).toBe(
      '**Responsibilities**\n\nLead it.',
    );
    expect(htmlToMarkdown('<strong><h3>Benefits</h3></strong>')).toBe('### Benefits');
  });

  // CommonMark closes a run after punctuation only when a space or more punctuation follows.
  it('moves the punctuation of a label glued to its value outside the markers', () => {
    expect(htmlToMarkdown('<p><strong>Website:</strong>https://x.test</p>')).toBe(
      '**Website**:https://x.test',
    );
    expect(htmlToMarkdown('<p><strong>Location:</strong> Remote</p>')).toBe('**Location:** Remote');
    expect(htmlToMarkdown('<p><strong>Project Role :</strong>Developer</p>')).toBe(
      '**Project Role** :Developer',
    );
  });

  // The space inside the <strong> ends up after the marker, so nothing is glued to it.
  it('leaves a label whose own text ends in a space alone', () => {
    expect(htmlToMarkdown('<p><strong>Project Role : </strong>Application Developer</p>')).toBe(
      '**Project Role :** Application Developer',
    );
  });
});
