import type {
  JobFacts,
  PlacesRequest,
  PlacesResponse,
  SettingsView,
  SubmitResult,
} from '@postingwatch/api/contract';
import {
  EMPTY_STATS,
  getApiUrl,
  getSentPostings,
  getStats,
  pickCoverSettings,
  tallySend,
} from './shared';
import type {
  CheckMessage,
  JobMessage,
  JobReply,
  PlacesMessage,
  PlacesReply,
  SentKeysMessage,
  SentKeysReply,
  SentPostings,
  Stats,
} from './shared';
import type { CheckOutcome } from '@postingwatch/core/extension-bridge';
import { answerCheckMessage, settleCheck } from './check-job';
import { findSentKeys, rememberSentKey } from './sent-keys';

const REQUEST_TIMEOUT_MS = 10_000;
const POLL_ALARM = 'poll';
const POLL_MINUTES = 1;
// Long enough to open the next posting, so clicking through a list reads as one count.
const SETTLE_MS = 6_000;
// LinkedIn's widest "Date posted" filter is the past month, so an older mark would
// show only on a search with no date.
const KEEP_SENT_MS = 30 * 24 * 60 * 60 * 1000;

/** What a page hands over: the posting, and its card's key when the list shows one. */
type Posting = Omit<JobMessage, 'type'>;

/** A posting on the badge. An unsent one keeps what the page handed over, for the worker to send again. */
type Counted = ({ state: 'unsent' } & Posting) | { state: 'sent' };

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

/**
 * How the API's city list reads each place. The page asks through here: its own requests carry
 * LinkedIn's origin, which the API's CORS turns away.
 */
async function judgePlaces({
  places,
  allowedLocations,
  excludedLocations,
}: PlacesRequest): Promise<PlacesReply> {
  try {
    const res = await fetch(`${await getApiUrl()}/api/places`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ places, allowedLocations, excludedLocations }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false };
    const { verdicts } = (await res.json()) as PlacesResponse;
    return { ok: true, verdicts };
  } catch {
    return { ok: false };
  }
}

// Changed only synchronously, so sends from several tabs can run at once without losing an update.
let stats: Stats = EMPTY_STATS;
let sentPostings: SentPostings = {};
// The postings on the badge, each until the API has answered it and SETTLE_MS
// passed with no posting handed over or answered.
const counted = new Map<string, Counted>();
// One send per posting at a time: a page resending one the worker is sending gets that answer.
const inFlight = new Map<string, Promise<JobReply>>();
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let isResending = false;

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

function countPosting(url: string, entry: Counted): void {
  counted.set(url, entry);
  clearTimeout(settleTimer);
  settleTimer = setTimeout(dropSent, SETTLE_MS);
  save();
}

function dropSent(): void {
  for (const [url, { state }] of counted) {
    if (state === 'sent') counted.delete(url);
  }
  save();
}

// In local storage, apart from the badge's state: the checkmarks outlive the browser session.
function markSent(url: string): void {
  const now = Date.now();
  const kept = Object.entries(sentPostings).filter(([, sentAt]) => now - sentAt <= KEEP_SENT_MS);
  sentPostings = { ...Object.fromEntries(kept), [url]: now };
  void chrome.storage.local.set({ sentPostings });
}

async function restore(): Promise<void> {
  stats = await getStats();
  sentPostings = await getSentPostings();
  const { counted: saved } = await chrome.storage.session.get('counted');
  // A sent posting's quiet period ran out with the worker; an unsent one is still unsent.
  for (const [url, entry] of Object.entries((saved ?? {}) as Record<string, Counted>)) {
    if (entry.state === 'unsent') counted.set(url, entry);
  }
  save();
}

/** A failed write costs the card's copies their flag, not the send. */
async function keepCardKey(cardKey: string | undefined): Promise<void> {
  if (!cardKey) return;
  try {
    await rememberSentKey(cardKey);
  } catch {
    // The worker's IndexedDB is unavailable: the copies go unflagged.
  }
}

async function handleJob({ facts, cardKey }: Posting): Promise<JobReply> {
  countPosting(facts.url, { state: 'unsent', facts, cardKey });
  try {
    const result = await postJob(facts);
    // A refused body is never sent again either, so it leaves the count like an answered one.
    countPosting(facts.url, { state: 'sent' });
    if (result.status === 'rejected') {
      const label = facts.title ?? facts.url;
      record({ sent: stats.sent + 1, lastError: `${label}: ${result.error}` });
      return { ok: true };
    }
    // Before the checkmark: storing it is what makes open pages ask about their keys again.
    await keepCardKey(cardKey);
    markSent(facts.url);
    record({ ...tallySend(stats, result), lastError: null });
    // The API is back, so what it missed goes now.
    void resendUnsent();
    const jobStatus = result.status === 'known' ? result.jobStatus : null;
    return { ok: true, id: result.id, status: result.status, ghost: result.ghost, jobStatus };
  } catch (err) {
    // Still counted: it goes with the next posting the API takes, or on the next poll.
    record({ lastError: err instanceof Error ? err.message : String(err) });
    return { ok: false };
  }
}

function sendJob(posting: Posting): Promise<JobReply> {
  const { url } = posting.facts;
  const sending = inFlight.get(url) ?? handleJob(posting).finally(() => inFlight.delete(url));
  inFlight.set(url, sending);
  return sending;
}

async function lookUpSentKeys({ keys }: SentKeysMessage): Promise<SentKeysReply> {
  try {
    return { ok: true, sent: await findSentKeys(keys) };
  } catch {
    return { ok: false };
  }
}

/**
 * Sends each posting the API never got, in the order they were read, and stops at the
 * first it still does not take. The page sends only the posting it shows, so nothing
 * else would send one it has moved on from.
 */
async function resendUnsent(): Promise<void> {
  if (isResending) return;
  isResending = true;
  try {
    for (const url of [...counted.keys()]) {
      const entry = counted.get(url);
      if (entry?.state !== 'unsent') continue;
      if (!(await sendJob(entry)).ok) return;
    }
  } finally {
    isResending = false;
  }
}

// A message can be what woke a stopped worker, so each one waits for the saved state.
const restored = restore();

chrome.runtime.onMessage.addListener(
  (
    message: JobMessage | PlacesMessage | SentKeysMessage | CheckMessage,
    sender,
    reply: (reply: JobReply | PlacesReply | SentKeysReply | CheckOutcome | boolean) => void,
  ) => {
    if (message?.type === 'job') {
      const { facts, cardKey } = message;
      void restored
        .then(() => sendJob({ facts, cardKey }))
        .then((answer) => {
          reply(answer);
          void settleCheck(sender.tab?.id, facts.url, answer);
        });
      return true;
    }
    if (
      message?.type === 'dashboard-hello' ||
      message?.type === 'check-job' ||
      message?.type === 'is-check-tab'
    ) {
      void answerCheckMessage(message, sender).then(reply);
      return true;
    }
    if (message?.type === 'sent-keys') {
      void lookUpSentKeys(message).then(reply);
      return true;
    }
    if (message?.type === 'places') {
      void judgePlaces(message).then(reply);
      return true;
    }
    return false;
  },
);

// The dashboard edits the settings and the API comes back up, and nothing reaches here
// when either happens.
chrome.alarms.create(POLL_ALARM, { periodInMinutes: POLL_MINUTES });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== POLL_ALARM) return;
  void refreshCoverSettings();
  void restored.then(resendUnsent);
});
void refreshCoverSettings();
