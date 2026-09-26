import type { JobCounts, JobFacts, SettingsView, SubmitResult } from '@jobbot/api/contract';
import { badgeOf, getApiUrl, getStats, tallySend } from './shared';
import type { CoverSettings, JobMessage, JobReply, Stats } from './shared';

const REQUEST_TIMEOUT_MS = 10_000;
const POLL_ALARM = 'poll';
const POLL_MINUTES = 1;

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

/** What the API has left to classify, all time. A window would hide an old job still queued. */
async function getBacklog(): Promise<number> {
  const res = await fetch(`${await getApiUrl()}/api/jobs/counts?days=0`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`API answered ${res.status}`);
  const counts = (await res.json()) as JobCounts;
  return (counts.pending ?? 0) + (counts.processing ?? 0);
}

/** A backlog the API would not give up is not a send failure: keep the last number, stay quiet. */
async function backlogOr(fallback: number): Promise<number> {
  try {
    return await getBacklog();
  } catch {
    return fallback;
  }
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
    const { workTypes, allowedLocations, blacklistedCompanies } =
      (await res.json()) as Partial<SettingsView>;
    if (
      !Array.isArray(workTypes) ||
      !Array.isArray(allowedLocations) ||
      !Array.isArray(blacklistedCompanies)
    ) {
      return;
    }
    const coverSettings: CoverSettings = { workTypes, allowedLocations, blacklistedCompanies };
    await chrome.storage.local.set({ coverSettings });
  } catch {
    // The API is down or restarting: the next poll tries again.
  }
}

async function record(change: Partial<Stats>): Promise<void> {
  const stats: Stats = { ...(await getStats()), ...change };
  await chrome.storage.session.set({ stats });
  await chrome.action.setBadgeText({ text: badgeOf(stats) });
}

async function handleJob(facts: JobFacts): Promise<JobReply> {
  try {
    const result = await postJob(facts);
    const stats = await getStats();
    if (result.status === 'rejected') {
      const label = facts.title ?? facts.url;
      await record({ sent: stats.sent + 1, lastError: `${label}: ${result.error}` });
      return { ok: true };
    }
    await record({
      ...tallySend(stats, result),
      pending: await backlogOr(stats.pending),
      lastError: null,
    });
    return { ok: true, status: result.status, ghost: result.ghost };
  } catch (err) {
    await record({ lastError: err instanceof Error ? err.message : String(err) });
    return { ok: false };
  }
}

// Sends from several tabs run one after another, so the tally is read and
// written by one at a time.
let queue: Promise<unknown> = Promise.resolve();

chrome.runtime.onMessage.addListener(
  (message: JobMessage, _sender, reply: (reply: JobReply) => void) => {
    if (message?.type !== 'job') return false;
    queue = queue.then(() => handleJob(message.facts).then(reply));
    return true;
  },
);

// The backlog and the settings both change without this extension — the worker
// drains the one and the dashboard edits the other — and nothing reaches here when they do.
chrome.alarms.create(POLL_ALARM, { periodInMinutes: POLL_MINUTES });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== POLL_ALARM) return;
  queue = queue.then(async () => {
    const { pending } = await getStats();
    await record({ pending: await backlogOr(pending) });
  });
  void refreshCoverSettings();
});
void refreshCoverSettings();
