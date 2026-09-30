import type React from 'react';
import { flushSync } from 'react-dom';
import { toggleLineComments } from '../lib/line-comments';
import { Textarea, type TextareaProps } from './ui/textarea';

type LineCommentTextareaProps = Omit<TextareaProps, 'value' | 'onChange' | 'onKeyDown'> & {
  value: string;
  onChange: (value: string) => void;
};

// A Mac takes VS Code's binding on Command, so the hint names the key that works there.
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

const KBD_CLASS =
  'rounded border border-border bg-muted px-1 font-mono text-[10px] text-foreground';

/** VS Code's binding, Ctrl+/ or Cmd+/: the slash character, or the key a US layout puts it on. */
const isToggleCommentKey = (e: React.KeyboardEvent): boolean =>
  (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '/' || e.code === 'Slash');

/** A textarea whose Ctrl+/ comments the selected lines out or back in, as in VS Code. */
export function LineCommentTextarea({ value, onChange, ...props }: LineCommentTextareaProps) {
  const toggle = (el: HTMLTextAreaElement) => {
    const edit = toggleLineComments(el.value, el.selectionStart, el.selectionEnd);
    el.setSelectionRange(edit.from, edit.to);
    // insertText is the one edit a browser keeps on its undo stack, so Ctrl+Z takes a toggle
    // back. Without it (happy-dom) the value is set instead, which clears that stack.
    if (!document.execCommand?.('insertText', false, edit.insert)) {
      const next = el.value.slice(0, edit.from) + edit.insert + el.value.slice(edit.to);
      flushSync(() => onChange(next));
    }
    el.setSelectionRange(edit.selectionStart, edit.selectionEnd);
  };

  return (
    <>
      <Textarea
        {...props}
        aria-keyshortcuts="Control+/ Meta+/"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (!isToggleCommentKey(e)) return;
          e.preventDefault();
          toggle(e.currentTarget);
        }}
      />
      <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <kbd className={KBD_CLASS}>{IS_MAC ? '⌘' : 'Ctrl'}</kbd>
        <kbd className={KBD_CLASS}>/</kbd>
        comments the selected lines out or back in
      </span>
    </>
  );
}
