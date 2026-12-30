// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import type { GhostAssessment } from '@postingwatch/api/contract';
import { MARKER_ID, markerText, showMarker } from '#src/scripts/marker.js';

const GHOST: GhostAssessment = {
  verdict: 'ghost',
  signals: [{ id: 'reposted', detail: 'Reposted 2 hours ago' }, { id: 'template' }],
};
const STALE: GhostAssessment = { verdict: 'ghost', signals: [{ id: 'stale', detail: '45 days' }] };

let first: Element;
let second: Element;

beforeEach(() => {
  document.body.innerHTML = `
    <div id="pane-1"><h2>Frontend Engineer</h2><div class="description">About the job</div></div>
    <div id="pane-2"><h2>Backend Engineer</h2><div class="description">About the job</div></div>`;
  [first, second] = [...document.querySelectorAll('.description')];
});

const markers = () => document.querySelectorAll(`#${MARKER_ID}`);

describe('markerText', () => {
  it('names the signals of a likely ghost, and nothing else', () => {
    expect(markerText(GHOST)).toBe("Likely ghost: Posted again; Written by LinkedIn's generator");
    expect(markerText({ verdict: 'clear', signals: [] })).toBeNull();
    expect(markerText({ verdict: 'unknown', signals: [{ id: 'reposted' }] })).toBeNull();
    expect(markerText(null)).toBeNull();
    expect(markerText(undefined)).toBeNull();
  });
});

describe('showMarker', () => {
  it('puts one marker right above the description', () => {
    showMarker(document, first, GHOST);
    expect(markers()).toHaveLength(1);
    expect(first.previousElementSibling?.textContent).toBe(
      "Likely ghost: Posted again; Written by LinkedIn's generator",
    );
    expect(first.previousElementSibling?.getAttribute('role')).toBe('note');
  });

  it('replaces the marker when the selection moves, rather than adding a second', () => {
    showMarker(document, first, GHOST);
    showMarker(document, second, STALE);
    expect(markers()).toHaveLength(1);
    expect(second.previousElementSibling?.textContent).toBe('Likely ghost: Open a long time');
  });

  it('takes it down for a posting that is not a likely ghost, or not on screen', () => {
    showMarker(document, first, GHOST);
    showMarker(document, second, { verdict: 'clear', signals: [] });
    expect(markers()).toHaveLength(0);

    showMarker(document, first, GHOST);
    showMarker(document, null, GHOST);
    expect(markers()).toHaveLength(0);
  });

  // The content script's own MutationObserver sees every write this makes.
  describe('writes nothing', () => {
    const writesOf = async (act: () => void): Promise<MutationRecord[]> => {
      const writes: MutationRecord[] = [];
      const observer = new MutationObserver((records) => writes.push(...records));
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      act();
      await Promise.resolve();
      writes.push(...observer.takeRecords());
      observer.disconnect();
      return writes;
    };

    it('when the page already shows the verdict', async () => {
      showMarker(document, first, GHOST);
      expect(await writesOf(() => showMarker(document, first, GHOST))).toHaveLength(0);
    });

    it('when there is no marker and nothing to show', async () => {
      expect(await writesOf(() => showMarker(document, second, null))).toHaveLength(0);
      expect(await writesOf(() => showMarker(document, null, GHOST))).toHaveLength(0);
    });
  });
});
