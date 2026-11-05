import type { JobDetail } from '@postingwatch/api/contract';
import type { CheckOutcome } from '@postingwatch/core/extension-bridge';
import { canonicalUrl } from '@postingwatch/core/url';
import { getApiUrl } from './shared';
import type { CheckMessage, JobReply } from './shared';

const REQUEST_TIMEOUT_MS = 10_000;
// Chrome stops an idle MV3 worker at 30 s, losing the check, so it ends first; the posting is then
// left open unread, since closing a tab on a guess could hide a valid posting.
const CHECK_WAIT_MS = 25_000;
// Every LinkedIn posting's canonical form, the id-only link the content script reads.
const LINKEDIN_VIEW = 'https://www.linkedin.com/jobs/view/';

/** A check waiting on its tab: the job asked about, the posting opened for it, how it ends. */
interface PendingCheck {
  jobId: number;
  url: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (outcome: CheckOutcome) => void;
}

// By tab id. Lost when Chrome stops the worker; the bridge's own wait then answers failed.
const pending = new Map<number, PendingCheck>();

const failed = (error: string): CheckOutcome => ({ outcome: 'failed', error });
const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function toHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !URL.canParse(raw)) return null;
  const { protocol } = new URL(raw);
  return protocol === 'http:' || protocol === 'https:' ? raw : null;
}

/** Only the dashboard the API serves may ask: any other loopback page runs the bridge too. */
async function isDashboard({ origin, url }: chrome.runtime.MessageSender): Promise<boolean> {
  const pageOrigin = origin ?? (url && URL.canParse(url) ? new URL(url).origin : null);
  const apiUrl = await getApiUrl();
  return URL.canParse(apiUrl) && pageOrigin === new URL(apiUrl).origin;
}

/** The job's row on record, so a page that sends only an id can open nothing else. */
async function fetchJob(jobId: number): Promise<{ row: Partial<JobDetail> } | { error: string }> {
  try {
    const res = await fetch(`${await getApiUrl()}/api/jobs/${jobId}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return { error: `API answered ${res.status} for job ${jobId}` };
    return { row: (await res.json()) as Partial<JobDetail> };
  } catch (err) {
    return { error: `API unreachable: ${describe(err)}` };
  }
}

/** The first of the job's addresses that is a LinkedIn posting, in its canonical form. */
function linkedInPostingOf({ urls, url }: Partial<JobDetail>): string | null {
  const addresses = [...(Array.isArray(urls) ? urls : []), url].map(toHttpUrl);
  const postings = addresses.map((address) => address && canonicalUrl(address));
  return postings.find((posting) => posting?.startsWith(LINKEDIN_VIEW)) ?? null;
}

/** Out of the map with its timer cleared, so neither the wait nor a tab closing can end it again. */
function takeCheck(tabId: number): PendingCheck | undefined {
  const check = pending.get(tabId);
  pending.delete(tabId);
  clearTimeout(check?.timer);
  return check;
}

function waitForAnswer(tabId: number, jobId: number, url: string): Promise<CheckOutcome> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => takeCheck(tabId)?.resolve({ outcome: 'unread' }), CHECK_WAIT_MS);
    pending.set(tabId, { jobId, url, timer, resolve });
  });
}

async function openOtherBoard(jobId: number, raw: unknown): Promise<CheckOutcome> {
  const url = toHttpUrl(raw);
  if (!url) return failed(`job ${jobId} has no http(s) URL`);
  await chrome.tabs.create({ url, active: false });
  return { outcome: 'opened' };
}

/** Opens one row's posting in a tab behind; a LinkedIn one waits for the API's answer to its read. */
async function checkJob(jobId: number): Promise<CheckOutcome> {
  if (!Number.isInteger(jobId) || jobId <= 0) return failed(`not a job id: ${jobId}`);
  const found = await fetchJob(jobId);
  if ('error' in found) return failed(found.error);
  // A fetch or another tab dropped it since the dashboard listed it, so there is nothing to check.
  if (found.row.status !== 'passed') return { outcome: 'skipped' };
  const posting = linkedInPostingOf(found.row);
  try {
    if (!posting) return await openOtherBoard(jobId, found.row.url);
    const { id } = await chrome.tabs.create({ url: posting, active: false });
    return id === undefined ? { outcome: 'unread' } : await waitForAnswer(id, jobId, posting);
  } catch (err) {
    return failed(`could not open a tab: ${describe(err)}`);
  }
}

/** Closes the tab only on a drop of the job asked about, and never the tab the user is looking at. */
async function closeIfDropped(
  tabId: number,
  jobId: number,
  reply: JobReply,
): Promise<CheckOutcome> {
  if (reply.id !== jobId || reply.jobStatus !== 'dropped') return { outcome: 'kept' };
  try {
    if ((await chrome.tabs.get(tabId)).active) return { outcome: 'kept' };
    await chrome.tabs.remove(tabId);
    return { outcome: 'closed' };
  } catch {
    return { outcome: 'kept' };
  }
}

/** Ends the check whose tab sent this posting, by the API's answer; an unanswered send waits on. */
export async function settleCheck(
  tabId: number | undefined,
  postingUrl: string,
  reply: JobReply,
): Promise<void> {
  const check = tabId === undefined ? undefined : pending.get(tabId);
  if (tabId === undefined || !check || !reply.ok || canonicalUrl(postingUrl) !== check.url) return;
  // Taken before any await, so the removal this causes does not read as the user closing it.
  takeCheck(tabId);
  check.resolve(await closeIfDropped(tabId, check.jobId, reply));
}

/** The worker's answer to a check message; a page other than the dashboard gets a refusal. */
export async function answerCheckMessage(
  message: CheckMessage,
  sender: chrome.runtime.MessageSender,
): Promise<CheckOutcome | boolean> {
  if (message.type === 'is-check-tab') return pending.has(sender.tab?.id ?? -1);
  const isTrusted = await isDashboard(sender);
  if (message.type === 'dashboard-hello') return isTrusted;
  return isTrusted ? checkJob(message.jobId) : failed('not the PostingWatch dashboard');
}

chrome.tabs.onRemoved.addListener((tabId) => takeCheck(tabId)?.resolve({ outcome: 'unread' }));
