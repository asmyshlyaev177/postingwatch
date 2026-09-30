import type { JobFacts, SettingsView, SubmitResult } from '@jobbot/api/contract';
import { EMPTY_STATS, getApiUrl, getStats, pickCoverSettings, tallySend } from './shared';
import type { JobMessage, JobReply, Stats } from './shared';

const REQUEST_TIMEOUT_MS = 10_000;
const POLL_ALARM = 'poll';
const POLL_MINUTES = 1;
// Long enough to open the next posting, so clicking through a list reads as one count.
const SETTLE_MS = 6_000;

/** Whether the API has answered a posting a page handed over. */
type SendState = 'unsent' | 'sent';

/** The API's verdict on the facts, or `rejected` for a body it will never take: no point resending. */
async function postJob(
  facts: JobFacts,
): Promise<SubmitResult | { status: 'rejected'; error: string }> {
  const res = await fetch(`${await getApiUrl()}/api/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(facts),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status >= 400 && res.status < 500) {
    return {
      status: 'rejected',
      error: `API answered ${res.status}: ${(await res.text()).slice(0, 200)}`,
    };
  }
  if (!res.ok) throw new Error(`API answered ${res.status}`);
  return (await res.json()) as SubmitResult;
}

/**
 * The classifier's settings a card is covered by, stored for the content scripts. A
 * failed read keeps the last ones, so an API restart does not uncover the cards.
 */
async function refreshCoverSettings(): Promise<void> {
  try {
    const res = await fetch(`${await getApiUrl()}/api/settings`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return;
    const coverSettings = pickCoverSettings((await res.json()) as Partial<SettingsView>);
    if (coverSettings) await chrome.storage.local.set({ coverSettings });
  } catch {
    // The API is down or restarting: the next poll tries again.
  }
}

// Changed only synchronously, so sends from several tabs can run at once without losing an update.
let stats: Stats = EMPTY_STATS;
// The postings on the badge, each until the API has answered it and SETTLE_MS
// passed with no posting handed over or answered.
const counted = new Map<string, SendState>();
let settleTimer: ReturnType<typeof setTimeout> | undefined;

/** What this extension holds, not the API's backlog: the badge reports sending, not classifying. */
function getBadgeText(): string {
  if (stats.lastError) return '!';
  return counted.size > 0 ? String(counted.size) : '';
}

// Saved on every change: Chrome stops an idle worker, and the badge it drew stays.
function save(): void {
  void chrome.storage.session.set({ stats, counted: Object.fromEntries(counted) });
  void chrome.action.setBadgeText({ text: getBadgeText() });
}

function record(change: Partial<Stats>): void {
  stats = { ...stats, ...change };
  save();
}

function countPosting(url: string, state: SendState): void {
  counted.set(url, state);
  clearTimeout(settleTimer);
  settleTimer = setTimeout(dropSent, SETTLE_MS);
  save();
}

function dropSent(): void {
  for (const [url, state] of counted) {
    if (state === 'sent') counted.delete(url);
  }
  save();
}

async function restore(): Promise<void> {
  stats = await getStats();
  const { counted: saved } = await chrome.storage.session.get('counted');
  // A sent posting's quiet period ran out with the worker; an unsent one is still unsent.
  for (const [url, state] of Object.entries((saved ?? {}) as Record<string, SendState>)) {
    if (state === 'unsent') counted.set(url, state);
  }
  save();
}

async function handleJob(facts: JobFacts): Promise<JobReply> {
  countPosting(facts.url, 'unsent');
  try {
    const result = await postJob(facts);
    // A refused body is never sent again either, so it leaves the count like an answered one.
    countPosting(facts.url, 'sent');
    if (result.status === 'rejected') {
      const label = facts.title ?? facts.url;
      record({ sent: stats.sent + 1, lastError: `${label}: ${result.error}` });
      return { ok: true };
    }
    record({ ...tallySend(stats, result), lastError: null });
    return { ok: true, status: result.status, ghost: result.ghost };
  } catch (err) {
    // Unsent, so still counted: the page sends it again on its next change.
    record({ lastError: err instanceof Error ? err.message : String(err) });
    return { ok: false };
  }
}

// A message can be what woke a stopped worker, so each one waits for the saved state.
const restored = restore();

chrome.runtime.onMessage.addListener(
  (message: JobMessage, _sender, reply: (reply: JobReply) => void) => {
    if (message?.type !== 'job') return false;
    void restored.then(() => handleJob(message.facts)).then(reply);
    return true;
  },
);

// The dashboard edits the settings, and nothing reaches here when it does.
chrome.alarms.create(POLL_ALARM, { periodInMinutes: POLL_MINUTES });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) void refreshCoverSettings();
});
void refreshCoverSettings();
