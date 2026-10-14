// One-time move after the 2026-10-14 rename, so a browser keeps its read marks and dismissals.
// Delete this file, and its call in main.tsx, once the dashboard has loaded in that browser.
const OLD_PREFIX = 'jobbot:';
const NEW_PREFIX = 'postingwatch:';

export const moveOldStorageKeys = (): void => {
  const oldKeys = Object.keys(localStorage).filter((key) => key.startsWith(OLD_PREFIX));
  for (const oldKey of oldKeys) {
    const newKey = NEW_PREFIX + oldKey.slice(OLD_PREFIX.length);
    const value = localStorage.getItem(oldKey);
    if (value !== null && localStorage.getItem(newKey) === null)
      localStorage.setItem(newKey, value);
    localStorage.removeItem(oldKey);
  }
};
