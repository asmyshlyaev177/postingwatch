import { hash } from 'node:crypto';
import { hammingDistance as _hammingDistance } from '@nlptools/distance';
import { markdownToText } from './markdown.js';

const BITS = 128;

// Raw tokens make a board's re-typesetting (curly quotes, CAPS headings, inlined
// hrefs) read as new words — one posting scored 12/128 against its own copy.
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * A 128-bit SimHash as 32 hex chars, one vote per distinct word. Counted per occurrence, the
 * words every posting uses set most bits, and unrelated long postings sat 5-10 bits apart.
 */
export function computeSimhash(text: string): string {
  const votes = new Int32Array(BITS);
  for (const word of new Set(tokenize(text))) {
    // Four salted FNV-1a lanes shared their low bits; md5's 128 bits are independent.
    const digest = hash('md5', word, 'buffer');
    for (let i = 0; i < BITS; i++) votes[i] += (digest[i >> 3] >> (i & 7)) & 1 ? 1 : -1;
  }
  const print = Buffer.alloc(BITS / 8);
  for (let i = 0; i < BITS; i++) if (votes[i] > 0) print[i >> 3] |= 1 << (i & 7);
  return print.toString('hex');
}

/**
 * The print the classifier stores for a parsed description: its title, then its plain text.
 * Read as markdown, a numbered list's numbers would be words another board's bullets lack.
 */
export const computeDescriptionSimhash = (title: string, markdown: string): string =>
  computeSimhash(`${title}\n${markdownToText(markdown)}`);

/** Count differing bits between two 32-char hex SimHash strings (0–128). */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== 32 || b.length !== 32) return 128;
  return Number(_hammingDistance(BigInt('0x' + a), BigInt('0x' + b)));
}
