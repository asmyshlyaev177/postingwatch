// The wanted state lives in session storage: an MV3 worker sleeps after ~30 s idle,
// and a restart must not re-mute a browser unmuted for a captcha.
const MUTED_KEY = 'muted';

export async function isMutedWanted() {
  const stored = await chrome.storage.session.get(MUTED_KEY);
  return stored[MUTED_KEY] !== false;
}

export async function applyMuted(muted) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.map((tab) => chrome.tabs.update(tab.id, { muted }).catch(() => {})));
}

// The fetcher calls this over CDP on control.html, which works whether the worker is awake or not.
export async function setMuted(muted) {
  await chrome.storage.session.set({ [MUTED_KEY]: muted });
  await applyMuted(muted);
  return muted;
}
