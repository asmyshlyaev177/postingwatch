import type { ShownField } from './pane';

export const NOTICE_ID = 'postingwatch-read-notice';

const CAUSE = 'LinkedIn may have changed its layout.';
export const UNREADABLE_TEXT = `PostingWatch can't find this posting on the page and sent nothing. ${CAUSE}`;

const FIELD_NAMES: Record<ShownField, string> = {
  title: 'title',
  company: 'company',
  location: 'location',
  posted: 'date',
  workTypes: 'work type',
  description: 'description',
};
const LIST = new Intl.ListFormat('en', { type: 'conjunction' });

// Inline, because the page's own stylesheet knows nothing of this element. Fixed to the
// viewport, because an unreadable posting leaves nothing on the page to sit beside.
const NOTICE_STYLE = [
  'position: fixed',
  'left: 16px',
  'bottom: 16px',
  'z-index: 2147483647',
  'max-width: 360px',
  'padding: 8px 12px',
  'border: 1px solid #fdba74',
  'border-radius: 8px',
  'background: #fff7ed',
  'color: #7c2d12',
  'font: 600 14px/1.4 system-ui, sans-serif',
  'box-shadow: 0 2px 8px rgb(0 0 0 / 0.15)',
].join(';');

/** What the notice says of a posting read without some of what every posting shows, or null. */
export function incompleteText(missing: readonly ShownField[]): string | null {
  if (missing.length === 0) return null;
  const names = LIST.format(missing.map((field) => FIELD_NAMES[field]));
  return `PostingWatch couldn't read this posting's ${names}. ${CAUSE}`;
}

function createNotice(doc: Document, text: string): HTMLElement {
  const notice = doc.createElement('div');
  notice.id = NOTICE_ID;
  notice.setAttribute('role', 'status');
  notice.textContent = text;
  notice.style.cssText = NOTICE_STYLE;
  return notice;
}

/**
 * One notice per page. It writes only on a change: the observer that calls this sees its
 * writes and would call it again.
 */
export function showNotice(doc: Document, text: string | null): void {
  const current = doc.getElementById(NOTICE_ID);
  if ((current?.textContent ?? null) === text) return;
  current?.remove();
  if (text) doc.body.append(createNotice(doc, text));
}
