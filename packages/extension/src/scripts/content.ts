import type { GhostAssessment } from '@jobbot/api/contract';
import { showBlocked } from './blocked';
import { showMarker } from './marker';
import { findOpenPosting, readPosting } from './pane';
import { showSent } from './sent';
import { getCoverSettings, getSentPostings, NO_COVER_SETTINGS } from './shared';
import type { CoverSettings, JobMessage, JobReply, SentPostings } from './shared';

const SETTLE_MS = 500;

// The ghost verdict of each posting the service worker confirmed. A failed send
// stays out, so the next change on the page sends it again.
const verdicts = new Map<string, GhostAssessment | null>();
let coverSettings: CoverSettings = NO_COVER_SETTINGS;
let sentPostings: SentPostings = {};
let timer: ReturnType<typeof setTimeout> | undefined;
let sending = false;
let again = false;

async function sendOpenJob(): Promise<void> {
  if (sending) {
    again = true;
    return;
  }
  // A posting is sent from the tab being looked at, not from one open behind it.
  if (document.visibilityState !== 'visible') return;
  const open = findOpenPosting(document, location.href);
  showMarker(document, open?.description ?? null, open ? verdicts.get(open.id) : null);
  if (!open || verdicts.has(open.id)) return;
  sending = true;
  try {
    const message: JobMessage = { type: 'job', facts: readPosting(open) };
    const reply = (await chrome.runtime.sendMessage(message)) as JobReply | undefined;
    if (!reply?.ok) return;
    verdicts.set(open.id, reply.ghost ?? null);
    // Marked on the next pass, against the page as it is once the reply is in.
    again = true;
  } catch {
    // The extension was reloaded under this page: the next change retries.
  } finally {
    sending = false;
    if (again) {
      again = false;
      schedule();
    }
  }
}

// Covers and checkmarks are drawn in a hidden tab too, so the list is right the moment it shows.
function onSettled(): void {
  showBlocked(document, coverSettings);
  showSent(document, sentPostings);
  void sendOpenJob();
}

function schedule(): void {
  clearTimeout(timer);
  timer = setTimeout(onSettled, SETTLE_MS);
}

async function loadCoverSettings(): Promise<void> {
  coverSettings = await getCoverSettings();
  schedule();
}

async function loadSentPostings(): Promise<void> {
  sentPostings = await getSentPostings();
  schedule();
}

new MutationObserver(schedule).observe(document.documentElement, {
  childList: true,
  subtree: true,
});
document.addEventListener('visibilitychange', schedule);
// The service worker stores the settings each time the API gives them and each posting it
// takes, so a dashboard edit or a send from any tab reaches an open page without a reload.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.coverSettings) void loadCoverSettings();
  if (changes.sentPostings) void loadSentPostings();
});
void loadCoverSettings();
void loadSentPostings();
schedule();
