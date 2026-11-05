import { DASHBOARD_SOURCE, EXTENSION_SOURCE } from '@postingwatch/core/extension-bridge';
import type { BridgeMessage, CheckOutcome, PageMessage } from '@postingwatch/core/extension-bridge';
import type { CheckMessage } from './shared';

// Past the worker's 10 s GET plus its 25 s wait for a tab, so its `unread` arrives before this gives up.
const ANSWER_WAIT_MS = 45_000;

function post(message: BridgeMessage): void {
  window.postMessage(message, location.origin);
}

const isRequestId = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isJobId = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0;

/** A message the dashboard page posted to itself, or null for anything else on the window. */
function readPageMessage(event: MessageEvent): PageMessage | null {
  if (event.source !== window || event.origin !== location.origin) return null;
  const data = event.data as Partial<Record<string, unknown>> | null;
  if (typeof data !== 'object' || data?.source !== DASHBOARD_SOURCE) return null;
  if (data.type === 'ping') return { source: DASHBOARD_SOURCE, type: 'ping' };
  if (data.type !== 'check-job' || !isRequestId(data.requestId) || !isJobId(data.jobId))
    return null;
  return {
    source: DASHBOARD_SOURCE,
    type: 'check-job',
    requestId: data.requestId,
    jobId: data.jobId,
  };
}

const isOutcome = (reply: unknown): reply is CheckOutcome =>
  typeof reply === 'object' && reply !== null && 'outcome' in reply;

async function askWorker(jobId: number): Promise<CheckOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silence = new Promise<CheckOutcome>((resolve) => {
    timer = setTimeout(
      () => resolve({ outcome: 'failed', error: 'the extension did not answer' }),
      ANSWER_WAIT_MS,
    );
  });
  try {
    const message: CheckMessage = { type: 'check-job', jobId };
    const reply: unknown = await Promise.race([chrome.runtime.sendMessage(message), silence]);
    return isOutcome(reply) ? reply : { outcome: 'failed', error: 'the extension did not answer' };
  } catch (err) {
    return { outcome: 'failed', error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function relay(event: MessageEvent): Promise<void> {
  const message = readPageMessage(event);
  if (!message) return;
  if (message.type === 'ping') return post({ source: EXTENSION_SOURCE, type: 'ready' });
  const result = await askWorker(message.jobId);
  post({ source: EXTENSION_SOURCE, type: 'check-result', requestId: message.requestId, result });
}

// Every loopback page loads this script; only the one the worker knows as the dashboard hears back.
async function start(): Promise<void> {
  let isAccepted: unknown;
  try {
    const hello: CheckMessage = { type: 'dashboard-hello' };
    isAccepted = await chrome.runtime.sendMessage(hello);
  } catch {
    return;
  }
  // The API URL names another origin, which the dashboard can tell apart from no extension at all.
  if (isAccepted === false) return post({ source: EXTENSION_SOURCE, type: 'refused' });
  if (isAccepted !== true) return;
  window.addEventListener('message', (event) => void relay(event));
  post({ source: EXTENSION_SOURCE, type: 'ready' });
}

void start();
