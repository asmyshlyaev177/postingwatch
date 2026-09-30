// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React, { useState } from 'react';
import { LineCommentTextarea } from '#src/components/LineCommentTextarea.js';

const SITES = 'https://a.example/jobs\nhttps://b.example/jobs';

afterEach(() => {
  cleanup();
  // happy-dom has none; a test that stubs one takes it away again.
  delete (document as { execCommand?: unknown }).execCommand;
});

function Harness() {
  const [value, setValue] = useState(SITES);
  return <LineCommentTextarea aria-label="Job sites" value={value} onChange={setValue} />;
}

const open = (): HTMLTextAreaElement => {
  render(<Harness />);
  const box = screen.getByLabelText('Job sites') as HTMLTextAreaElement;
  box.focus();
  return box;
};

const putCaretBefore = (box: HTMLTextAreaElement, needle: string) => {
  const at = box.value.indexOf(needle);
  box.setSelectionRange(at, at);
};

describe('LineCommentTextarea', () => {
  it('shows its shortcut beside the field, and announces it', () => {
    const box = open();

    expect(box.getAttribute('aria-keyshortcuts')).toBe('Control+/ Meta+/');
    expect([...document.querySelectorAll('kbd')].map((k) => k.textContent)).toEqual(['Ctrl', '/']);
    expect(screen.getByText(/comments the selected lines out or back in/)).toBeTruthy();
  });

  // Every real browser takes this path: insertText is the one edit its undo stack keeps.
  it('makes the edit through insertText where the browser has it', () => {
    const execCommand = vi.fn((_command: string, _showUi: boolean, text: string) => {
      const el = document.activeElement as HTMLTextAreaElement;
      const next = el.value.slice(0, el.selectionStart) + text + el.value.slice(el.selectionEnd);
      fireEvent.input(el, { target: { value: next } });
      return true;
    });
    Object.assign(document, { execCommand });
    const box = open();
    putCaretBefore(box, 'https://b');
    fireEvent.keyDown(box, { key: '/', code: 'Slash', ctrlKey: true });

    expect(execCommand).toHaveBeenCalledWith('insertText', false, '// https://b.example/jobs');
    expect(box.value).toBe('https://a.example/jobs\n// https://b.example/jobs');
    expect(box.selectionStart).toBe(box.value.indexOf('https://b'));
  });

  it('takes the key a US layout puts the slash on, whatever the layout types there', () => {
    const box = open();
    putCaretBefore(box, 'https://a');
    fireEvent.keyDown(box, { key: '.', code: 'Slash', ctrlKey: true });

    expect(box.value).toBe('// https://a.example/jobs\nhttps://b.example/jobs');
  });

  it('leaves a plain slash, and AltGr with it, to the browser', () => {
    const box = open();

    expect(fireEvent.keyDown(box, { key: '/', code: 'Slash' })).toBe(true);
    expect(fireEvent.keyDown(box, { key: '/', code: 'Slash', ctrlKey: true, altKey: true })).toBe(
      true,
    );
    expect(box.value).toBe(SITES);
  });
});
