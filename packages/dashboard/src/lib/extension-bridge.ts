import { useEffect, useState } from 'react';
import {
  DASHBOARD_SOURCE,
  EXTENSION_SOURCE,
  type BridgeMessage,
  type CheckOutcome,
  type PageMessage,
} from '@postingwatch/core/extension-bridge';

// The extension's LinkedIn check takes up to about 30 s, so twice that means no answer is coming.
const CHECK_TIMEOUT_MS = 60_000;
// The bridge may load before or after this page; past these pings only its unprompted ready counts.
const PING_EVERY_MS = 500;
const PING_TRIES = 10;

function postToBridge(message: PageMessage): void {
  window.postMessage(message, location.origin);
}

const isBridgeMessage = (data: unknown): data is BridgeMessage =>
  typeof data === 'object' && data !== null && 'source' in data && data.source === EXTENSION_SOURCE;

/** Calls `onMessage` with each message the bridge script posts to this page, and nothing else. */
function onBridgeMessage(onMessage: (message: BridgeMessage) => void): () => void {
  const listener = (event: MessageEvent<unknown>) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (isBridgeMessage(event.data)) onMessage(event.data);
  };
  window.addEventListener('message', listener);
  return () => window.removeEventListener('message', listener);
}

/** Asks the extension to open one job in a background tab, and resolves with what became of it. */
export function checkJob(jobId: number): Promise<CheckOutcome> {
  // Not crypto.randomUUID: it exists only in a secure context, and a phone opens the LAN address.
  const requestId = crypto.getRandomValues(new Uint32Array(2)).join('-');
  return new Promise((resolve) => {
    const settle = (result: CheckOutcome) => {
      clearTimeout(timer);
      stopListening();
      resolve(result);
    };
    const timer = setTimeout(
      () =>
        settle({
          outcome: 'failed',
          error: `The extension did not answer in ${CHECK_TIMEOUT_MS / 1000} s`,
        }),
      CHECK_TIMEOUT_MS,
    );
    const stopListening = onBridgeMessage((message) => {
      if (message.type === 'check-result' && message.requestId === requestId)
        settle(message.result);
    });
    postToBridge({ source: DASHBOARD_SOURCE, type: 'check-job', requestId, jobId });
  });
}

/** What the page knows of the extension: still pinging, no answer, wrong API URL, or ready. */
export type ExtensionState = 'detecting' | 'missing' | 'refused' | 'ready';

/** Pings the bridge until it answers, reporting missing once the pings run out; its later answers still count. */
function watchBridge(onState: (state: ExtensionState) => void): () => void {
  let pings = 0;
  const ping = () => {
    if (pings < PING_TRIES) {
      postToBridge({ source: DASHBOARD_SOURCE, type: 'ping' });
      pings += 1;
      return;
    }
    clearInterval(timer);
    onState('missing');
  };
  const timer = setInterval(ping, PING_EVERY_MS);
  const stopListening = onBridgeMessage((message) => {
    if (message.type === 'check-result') return;
    clearInterval(timer);
    onState(message.type);
  });
  ping();
  return () => {
    clearInterval(timer);
    stopListening();
  };
}

export function useExtensionState(): ExtensionState {
  const [state, setState] = useState<ExtensionState>('detecting');
  useEffect(() => watchBridge(setState), []);
  return state;
}
