import type { ReactNode } from 'react';
import { Button } from './ui/button';

/** A header control that cannot be used yet, saying why on hover and to a screen reader. */
export function DisabledButton({
  reason,
  children,
}: {
  reason: string | undefined;
  children: ReactNode;
}) {
  // aria-disabled, not disabled: a disabled button takes no focus, so a keyboard never hears why.
  // The title sits on the wrapper because the button takes no pointer events.
  return (
    <span title={reason} className="inline-flex">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-disabled="true"
        aria-description={reason}
        className="pointer-events-none text-muted-foreground opacity-50"
      >
        {children}
      </Button>
    </span>
  );
}
