import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../../lib/utils';

interface ModalProps {
  onClose: () => void;
  className?: string;
  children: ReactNode;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/**
 * A modal <dialog>, open while mounted. `showModal` puts it in the browser's top layer,
 * above the list's sticky table header, which outranked it as a positioned element.
 */
export function Modal({ onClose, className, children, ...labels }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      {...labels}
      onClose={onClose}
      // A click on the backdrop targets the dialog itself, never a child.
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={cn(
        'm-auto rounded-lg border border-border bg-background p-0 text-foreground shadow-lg backdrop:bg-foreground/40',
        className,
      )}
    >
      {children}
    </dialog>
  );
}
