import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { toggleLineComments, toggleLines } from '#src/lib/line-comments.js';

/** Applies the toggle to text whose selection is marked with [ and ], or a single | for a caret. */
function toggle(marked: string): string {
  const caret = marked.indexOf('|');
  const start = caret === -1 ? marked.indexOf('[') : caret;
  const end = caret === -1 ? marked.indexOf(']') - 1 : caret;
  const text = marked.replace(/[[\]|]/g, '');
  const edit = toggleLineComments(text, start, end);
  const next = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
  if (edit.selectionStart === edit.selectionEnd) {
    return `${next.slice(0, edit.selectionStart)}|${next.slice(edit.selectionStart)}`;
  }
  return `${next.slice(0, edit.selectionStart)}[${next.slice(edit.selectionStart, edit.selectionEnd)}]${next.slice(edit.selectionEnd)}`;
}

describe('toggleLineComments', () => {
  it("comments the caret's line out, the caret moving with its text", () => {
    expect(toggle('https://a\nhttps://|b\nhttps://c')).toBe('https://a\n// https://|b\nhttps://c');
  });

  it('comments it back in from anywhere on the line', () => {
    expect(toggle('https://a\n// https://|b')).toBe('https://a\nhttps://|b');
    expect(toggle('|// https://b')).toBe('|https://b');
  });

  it('takes a marker off with or without the space after it', () => {
    expect(toggle('//https://|b')).toBe('https://|b');
  });

  it('comments every selected line out, a comment already there included, when any is not one', () => {
    expect(toggle('[https://a\n// note\nhttps://b]')).toBe(
      '[// https://a\n// // note\n// https://b]',
    );
  });

  it('comments every selected line back in when each already is one', () => {
    expect(toggle('[// https://a\n// https://b]')).toBe('[https://a\nhttps://b]');
  });

  it('passes over blank lines in a selection, and comments one that is alone', () => {
    expect(toggle('[https://a\n\nhttps://b]')).toBe('[// https://a\n\n// https://b]');
    expect(toggle('https://a\n|\nhttps://b')).toBe('https://a\n// |\nhttps://b');
  });

  it('leaves out the line a selection ends at the very start of', () => {
    expect(toggle('[https://a\n]https://b')).toBe('[// https://a\n]https://b');
  });

  it('puts the markers at the shallowest indent of the lines it comments', () => {
    expect(toggle('[  a\n    b]')).toBe('[  // a\n  //   b]');
    expect(toggle('[  // a\n  //   b]')).toBe('[  a\n    b]');
  });

  it('keeps the new marker inside a selection that starts at the line', () => {
    expect(toggle('[https://a]')).toBe('[// https://a]');
  });

  it('writes a marker taken off without its space back with one', () => {
    expect(toggle(toggle('//|x'))).toBe('// |x');
  });

  it('works on the first line and on the last, with no line break around', () => {
    expect(toggle('|a')).toBe('// |a');
    expect(toggle('a\n|b')).toBe('a\n// |b');
    expect(toggle('|')).toBe('// |');
  });
});

describe('for any lines and selection', () => {
  const lineArb = fc.oneof(
    fc.constantFrom('https://a.example/', '  https://b.example/', '', '   ', 'x'),
    fc.constantFrom('// https://c.example/', '  // note', '// '),
  );
  const linesArb = fc.array(lineArb, { minLength: 1, maxLength: 8 });
  const caseArb = linesArb
    .map((lines) => lines.join('\n'))
    .chain((text) =>
      fc
        .tuple(fc.nat({ max: text.length }), fc.nat({ max: text.length }))
        .map(([a, b]) => ({ text, start: Math.min(a, b), end: Math.max(a, b) })),
    );

  // Not the other way round: uncommented markers at several depths come back at the
  // shallowest one, as they do in VS Code.
  it('gives the lines back when a press that commented them out is pressed again', () => {
    fc.assert(
      fc.property(linesArb, (lines) => {
        const first = toggleLines(lines);
        fc.pre(first.changes.some((change) => change?.inserted));
        expect(toggleLines(first.lines).lines).toEqual(lines);
      }),
      { numRuns: 1000 },
    );
  });

  // Only a caret: a selection ending inside the marker of its last line lands at that line's
  // start once the marker is gone, and VS Code's rule then leaves the line out. Only comments
  // written `// `, as the toggle writes them: the pool has no `//x`, which comes back as `// x`.
  it('gives the text back when Ctrl+/ is pressed twice at a caret, over comments it wrote', () => {
    fc.assert(
      fc.property(caseArb, ({ text, start }) => {
        const first = toggleLineComments(text, start, start);
        const once = text.slice(0, first.from) + first.insert + text.slice(first.to);
        const second = toggleLineComments(once, first.selectionStart, first.selectionEnd);
        expect(once.slice(0, second.from) + second.insert + once.slice(second.to)).toBe(text);
      }),
      { numRuns: 1000 },
    );
  });

  it('changes only whole lines the selection covers, and keeps the selection inside the text', () => {
    fc.assert(
      fc.property(caseArb, ({ text, start, end }) => {
        const edit = toggleLineComments(text, start, end);
        const next = text.slice(0, edit.from) + edit.insert + text.slice(edit.to);

        expect(edit.from === 0 || text[edit.from - 1] === '\n').toBe(true);
        expect(edit.to === text.length || text[edit.to] === '\n').toBe(true);
        expect(edit.from).toBeLessThanOrEqual(start);
        expect(0 <= edit.selectionStart && edit.selectionStart <= edit.selectionEnd).toBe(true);
        expect(edit.selectionEnd).toBeLessThanOrEqual(next.length);
      }),
      { numRuns: 1000 },
    );
  });
});
