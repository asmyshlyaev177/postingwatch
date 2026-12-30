import type { GhostAssessment } from '@postingwatch/api/contract';
import { GHOST_SIGNAL_LABELS } from '@postingwatch/core/drop-labels';

export const MARKER_ID = 'postingwatch-ghost-marker';

// Inline, because the page's own stylesheet knows nothing of this element.
const MARKER_STYLE = [
  'margin: 0 0 12px',
  'padding: 8px 12px',
  'border: 1px solid #fdba74',
  'border-radius: 8px',
  'background: #fff7ed',
  'color: #7c2d12',
  'font: 600 14px/1.4 system-ui, sans-serif',
].join(';');

/** What the marker says, or null when there is nothing to warn about. */
export function markerText(ghost: GhostAssessment | null | undefined): string | null {
  if (ghost?.verdict !== 'ghost') return null;
  return `Likely ghost: ${ghost.signals.map((signal) => GHOST_SIGNAL_LABELS[signal.id]).join('; ')}`;
}

function createMarker(doc: Document, text: string): HTMLElement {
  const marker = doc.createElement('div');
  marker.id = MARKER_ID;
  marker.setAttribute('role', 'note');
  marker.textContent = text;
  marker.style.cssText = MARKER_STYLE;
  return marker;
}

/**
 * One marker per page, just above the open posting's description. It writes only on
 * a change: the observer that calls this sees its writes and would call it again.
 */
export function showMarker(
  doc: Document,
  anchor: Element | null,
  ghost: GhostAssessment | null | undefined,
): void {
  const text = anchor ? markerText(ghost) : null;
  const current = doc.getElementById(MARKER_ID);
  if (current?.textContent === text && current?.nextElementSibling === anchor) return;
  current?.remove();
  if (anchor && text) anchor.before(createMarker(doc, text));
}
