import { COMMENT_MARKER } from '@postingwatch/core/job-site-lines';

/** Replace `text[from, to)` with `insert`, then select `selectionStart`..`selectionEnd`. */
export interface LineCommentEdit {
  from: number;
  to: number;
  insert: string;
  selectionStart: number;
  selectionEnd: number;
}

/** A marker put in or taken out at `at`, a column of its line or an offset of the text. */
interface Change {
  at: number;
  removed: number;
  inserted: number;
}

/**
 * Comment out every line that holds text, or, when each of them already is a comment, take
 * the comments off. A blank line is left alone unless every line is blank, as in VS Code.
 */
export function toggleLines(lines: string[]): { lines: string[]; changes: (Change | null)[] } {
  const textLines = lines.filter((line) => line.trim() !== '');
  const isToggled = (line: string) => textLines.length === 0 || line.trim() !== '';
  const isUncommenting =
    textLines.length > 0 && textLines.every((l) => l.trimStart().startsWith(COMMENT_MARKER));
  const indent = Math.min(...lines.filter(isToggled).map((l) => l.length - l.trimStart().length));

  const changes = lines.map((line): Change | null => {
    if (!isToggled(line)) return null;
    if (!isUncommenting) return { at: indent, removed: 0, inserted: COMMENT_MARKER.length + 1 };
    const at = line.indexOf(COMMENT_MARKER);
    const hasSpace = line.startsWith(`${COMMENT_MARKER} `, at);
    return { at, removed: COMMENT_MARKER.length + (hasSpace ? 1 : 0), inserted: 0 };
  });
  const next = lines.map((line, i) => {
    const change = changes[i];
    if (!change) return line;
    const marker = change.inserted ? `${COMMENT_MARKER} ` : '';
    return line.slice(0, change.at) + marker + line.slice(change.at + change.removed);
  });
  return { lines: next, changes };
}

/** The whole lines a selection covers. One that ends at the start of a line leaves that
 *  line out, as VS Code does. */
function getLineRange(text: string, start: number, end: number): { from: number; to: number } {
  const from = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const lineEnd = text.indexOf('\n', last);
  return { from, to: lineEnd === -1 ? text.length : lineEnd };
}

/** An offset of the old text in the new one. `shouldKeepBefore` holds it ahead of a marker
 *  inserted right where it stands, so a selection's start takes the marker in and a caret does not. */
function mapOffset(offset: number, changes: Change[], shouldKeepBefore: boolean): number {
  let shift = 0;
  for (const change of changes) {
    if (shouldKeepBefore ? offset <= change.at : offset < change.at) break;
    if (offset < change.at + change.removed) return change.at + shift;
    shift += change.inserted - change.removed;
  }
  return offset + shift;
}

/** Ctrl+/ over the lines a selection covers, and where the selection goes after it. */
export function toggleLineComments(text: string, start: number, end: number): LineCommentEdit {
  const { from, to } = getLineRange(text, start, end);
  const lines = text.slice(from, to).split('\n');
  const toggled = toggleLines(lines);
  const changes: Change[] = [];
  let lineStart = from;
  lines.forEach((line, i) => {
    const change = toggled.changes[i];
    if (change) changes.push({ ...change, at: lineStart + change.at });
    lineStart += line.length + 1;
  });

  const isCaret = start === end;
  return {
    from,
    to,
    insert: toggled.lines.join('\n'),
    selectionStart: mapOffset(start, changes, !isCaret),
    selectionEnd: mapOffset(end, changes, false),
  };
}
