import { applyMuted, isMutedWanted } from './mute.js';

chrome.tabs.onCreated.addListener(async (tab) => {
  await chrome.tabs.update(tab.id, { muted: await isMutedWanted() }).catch(() => {});
});
chrome.runtime.onStartup.addListener(async () => applyMuted(await isMutedWanted()));
chrome.runtime.onInstalled.addListener(async () => applyMuted(await isMutedWanted()));
