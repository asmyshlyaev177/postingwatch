import type { GhostAssessment, JobFacts, PlaceVerdicts } from '@postingwatch/api/contract';
import { cardKeyOf, placesShown, showBlocked } from './blocked';
import { findCards, jobIdOf } from './cards';
import { showMarker } from './marker';
import { incompleteText, showNotice, UNREADABLE_TEXT } from './notice';
import { findOpenPosting, missingFields, openJobId, readPosting } from './pane';
import type { OpenPosting, ShownField } from './pane';
import { showSent } from './sent';
import { getCoverSettings, getSentPostings, NO_COVER_SETTINGS } from './shared';
import type {
  CheckMessage,
  CoverSettings,
  JobMessage,
  JobReply,
  PlacesMessage,
  PlacesReply,
  SentKeysMessage,
  SentKeysReply,
  SentPostings,
} from './shared';

const SETTLE_MS = 500;
// LinkedIn draws the pane within a second or two of a selection; one missing past this is not coming.
const UNREAD_GRACE_MS = 5_000;

// The ghost verdict of each posting the service worker confirmed. A failed send
// stays out, so the next change on the page sends it again.
const verdicts = new Map<string, GhostAssessment | null>();
// The fields each posting was read without, named by the notice while it stays open.
const missing = new Map<string, ShownField[]>();
// The posting the URL names that the page has not shown, and since when.
let unread: { id: string; since: number } | null = null;
let coverSettings: CoverSettings = NO_COVER_SETTINGS;
// How the API's city list read each card's place, under the cover settings in force.
const judgedPlaces = new Map<string, PlaceVerdicts>();
// The places of questions still out, so a pass meanwhile does not ask them again.
const askedPlaces = new Set<string>();
let sentPostings: SentPostings = {};
// Whether the worker found each card key among those sent lately. A found key stays found for
// days, so a send only has the others asked again.
const sentKeys = new Map<string, boolean>();
const askedKeys = new Set<string>();
// Counts the sends seen from any tab: an answer read before one may lack its key.
let sendsSeen = 0;
// The posting a tab the dashboard's Check New opened behind is for. The visible-tab rule spares the
// tab only until the worker has that posting or the tab moves on, so later browsing in it is ordinary.
let checkJobId: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let sending = false;
let again = false;

/** The notice on the posting the URL names: unshown past the grace, or read without some fields. */
function readWarning(open: OpenPosting | null): string | null {
  if (open) {
    unread = null;
    return incompleteText(missing.get(open.id) ?? []);
  }
  const id = openJobId(location.href);
  if (!id) {
    unread = null;
    return null;
  }
  if (unread?.id !== id) {
    unread = { id, since: Date.now() };
    // A pass when the grace ends, since the page may have gone quiet by then.
    setTimeout(schedule, UNREAD_GRACE_MS);
  }
  return Date.now() - unread.since >= UNREAD_GRACE_MS ? UNREADABLE_TEXT : null;
}

function isCheckRead(): boolean {
  const id = openJobId(location.href);
  return id !== null && id === checkJobId && !verdicts.has(id);
}

async function sendOpenJob(): Promise<void> {
  if (sending) {
    again = true;
    return;
  }
  // A posting is sent from the tab being looked at, not from one open behind it.
  if (document.visibilityState !== 'visible' && !isCheckRead()) return;
  const open = findOpenPosting(document, location.href);
  // Read until the worker confirms it, which also tells the notice what the read lacked.
  const facts = open && !verdicts.has(open.id) ? readPosting(open) : null;
  if (open && facts) missing.set(open.id, missingFields(facts));
  showMarker(document, open?.description ?? null, open ? verdicts.get(open.id) : null);
  showNotice(document, readWarning(open));
  if (open && facts) await sendPosting(open.id, facts);
}

/** The key of the open posting's card, when the list shows it. */
function openCardKey(id: string): string | undefined {
  const card = findCards(document).find((c) => jobIdOf(c) === id);
  return card && cardKeyOf(card);
}

async function sendPosting(id: string, facts: JobFacts): Promise<void> {
  sending = true;
  try {
    const message: JobMessage = { type: 'job', facts, cardKey: openCardKey(id) };
    const reply = (await chrome.runtime.sendMessage(message)) as JobReply | undefined;
    if (!reply?.ok) return;
    verdicts.set(id, reply.ghost ?? null);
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

const hasPlaceLists = (settings: CoverSettings): boolean =>
  settings.allowedLocations.length > 0 || settings.excludedLocations.length > 0;

/** Asks the API, through the service worker, how its city list reads the places not yet asked. */
async function judgeShownPlaces(): Promise<void> {
  const settings = coverSettings;
  if (!hasPlaceLists(settings)) return;
  const places = placesShown(document).filter((p) => !judgedPlaces.has(p) && !askedPlaces.has(p));
  if (places.length === 0) return;
  for (const place of places) askedPlaces.add(place);
  try {
    const { allowedLocations, excludedLocations } = settings;
    const message: PlacesMessage = { type: 'places', places, allowedLocations, excludedLocations };
    const reply = (await chrome.runtime.sendMessage(message)) as PlacesReply | undefined;
    // The API is down or restarting: the next change on the page asks again.
    if (!reply?.ok) return;
    // Read under settings since replaced: dropped, and asked again on the pass this schedules.
    if (settings === coverSettings) reply.verdicts.forEach((v) => judgedPlaces.set(v.place, v));
    schedule();
  } catch {
    // The extension was reloaded under this page: the next change asks again.
  } finally {
    for (const place of places) askedPlaces.delete(place);
  }
}

/** Asks the worker which of the shown cards' keys the API took lately, for the ones not yet asked. */
async function lookUpShownKeys(): Promise<void> {
  const shown = new Set(findCards(document).map(cardKeyOf));
  const keys = [...shown].filter(
    (key): key is string => !!key && !sentKeys.has(key) && !askedKeys.has(key),
  );
  if (keys.length === 0) return;
  for (const key of keys) askedKeys.add(key);
  const seen = sendsSeen;
  try {
    const message: SentKeysMessage = { type: 'sent-keys', keys };
    const reply = (await chrome.runtime.sendMessage(message)) as SentKeysReply | undefined;
    if (!reply?.ok) return;
    // Read before a send: dropped, and asked again on the pass this schedules.
    if (seen === sendsSeen) for (const key of keys) sentKeys.set(key, reply.sent.includes(key));
    schedule();
  } catch {
    // The extension was reloaded under this page: the next change asks again.
  } finally {
    for (const key of keys) askedKeys.delete(key);
  }
}

function forgetUnsentKeys(): void {
  sendsSeen += 1;
  for (const [key, isSent] of sentKeys) if (!isSent) sentKeys.delete(key);
  schedule();
}

const foundKeys = (): Set<string> =>
  new Set([...sentKeys].filter(([, isSent]) => isSent).map(([key]) => key));

// Covers and checkmarks are drawn in a hidden tab too, so the list is right the moment it shows.
function onSettled(): void {
  showBlocked(document, coverSettings, judgedPlaces, { keys: foundKeys(), sent: sentPostings });
  showSent(document, sentPostings);
  void judgeShownPlaces();
  void lookUpShownKeys();
  void sendOpenJob();
}

function schedule(): void {
  clearTimeout(timer);
  timer = setTimeout(onSettled, SETTLE_MS);
}

async function loadCoverSettings(): Promise<void> {
  coverSettings = await getCoverSettings();
  // Read against the old lists: each place is asked again.
  judgedPlaces.clear();
  schedule();
}

// Drawn at once: the worker stores a posting the moment the API takes it, and LinkedIn's redraws
// while the pane loads would hold a settled pass back by a second or more.
async function loadSentPostings(): Promise<void> {
  sentPostings = await getSentPostings();
  showSent(document, sentPostings);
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
  if (changes.sentPostings) {
    // The worker stores a card's key before its checkmark, so the store has it by now.
    forgetUnsentKeys();
    void loadSentPostings();
  }
});
async function askIsCheckTab(): Promise<void> {
  const loadedId = openJobId(location.href);
  try {
    const message: CheckMessage = { type: 'is-check-tab' };
    if ((await chrome.runtime.sendMessage(message)) !== true) return;
    checkJobId = loadedId;
    schedule();
  } catch {
    // The extension was reloaded under this page: an ordinary tab, then.
  }
}

void loadCoverSettings();
void loadSentPostings();
void askIsCheckTab();
schedule();
