import { findCards, jobIdOf } from './cards';
import { postingUrl } from './pane';
import type { SentPostings } from './shared';
import './sent.css';

export const SENT_CLASS = 'postingwatch-sent';
const LABEL = 'Sent to PostingWatch';

// A span, not a <p>: the covers read a card by counting its paragraphs.
function createMark(doc: Document): HTMLElement {
  const mark = doc.createElement('span');
  mark.className = SENT_CLASS;
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', LABEL);
  mark.title = LABEL;
  return mark;
}

export function isSent(card: Element, sent: SentPostings): boolean {
  const id = jobIdOf(card);
  return id !== null && Object.hasOwn(sent, postingUrl(id));
}

/**
 * Marks each card whose posting the API took and unmarks the rest. It writes only on
 * a change: the observer that calls this sees its writes and would call it again.
 */
export function showSent(doc: Document, sent: SentPostings): void {
  for (const card of findCards(doc)) {
    const mark = card.querySelector(`:scope > .${SENT_CLASS}`);
    if (Boolean(mark) === isSent(card, sent)) continue;
    if (mark) mark.remove();
    else card.append(createMark(doc));
  }
}
