import TurndownService from 'turndown';

const turndown = new TurndownService({
  headingStyle: 'atx',
  bulletListMarker: '-',
  codeBlockStyle: 'fenced',
});
// A button is the page's, never the posting's: LinkedIn's "… more" ended every description.
turndown.remove((node) => /^(?:script|style|noscript|iframe|svg|button)$/i.test(node.nodeName));
// Link text only: the URL is mostly a tracking redirect, and the classifier reads this too.
turndown.addRule('linkText', { filter: 'a', replacement: (content) => content });
// A rule, not remove(): turndown's own image rule outranks a removal. An image is a logo
// the dashboard would otherwise load from the employer's server.
turndown.addRule('noImages', { filter: 'img', replacement: () => '' });

const STARTS_WORD = /^[^\s\p{P}\p{S}]/u;
// A heading or a list item inside bold keeps its own syntax, which a marker would bury.
const BLOCK_SYNTAX = /^(?:#{1,6} |[-+*] |\d+\. |> )/;

/** One line of emphasis: its text between the markers, its edge whitespace outside them. */
function markLine(line: string, marker: string, isGlued: boolean): string {
  const [, lead = '', text = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(line) ?? [];
  if (!text || BLOCK_SYNTAX.test(text)) return line;
  // "**Website:**https" never closes: after punctuation a marker needs a space or punctuation next.
  const outside = isGlued && !trail ? (/\s*[\p{P}\p{S}]+$/u.exec(text)?.[0] ?? '') : '';
  const inside = text.slice(0, text.length - outside.length);
  return inside ? `${lead}${marker}${inside}${marker}${outside}${trail}` : line;
}

// A marker only marks text: against a line break, a blank line or a block's edge a parser
// prints it. LinkedIn puts a heading and the breaks after it in one <strong>.
const emphasis =
  (marker: string): TurndownService.ReplacementFunction =>
  (content, node) => {
    // Whitespace the element ends with, turndown writes after the marker: nothing is glued then.
    const isGlued =
      !/\s$/.test(node.textContent ?? '') && STARTS_WORD.test(node.nextSibling?.textContent ?? '');
    const lines = content.split('\n');
    return lines
      .map((line, i) => markLine(line, marker, isGlued && i === lines.length - 1))
      .join('\n');
  };
turndown.addRule('strong', { filter: ['strong', 'b'], replacement: emphasis('**') });
// `*`, not turndown's `_`: an underscore cannot open or close inside a word.
turndown.addRule('emphasis', { filter: ['em', 'i'], replacement: emphasis('*') });

/**
 * A posting's description as markdown, so its headings, paragraphs and lists survive.
 * The one writer of `JobFacts.description`, for the fetcher and the extension alike.
 */
export const htmlToMarkdown = (html: string | HTMLElement): string =>
  turndown.turndown(html).trim();
