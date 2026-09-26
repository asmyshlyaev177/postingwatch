import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { DEFAULT_API_URL, EMPTY_STATS, getApiUrl, getStats } from '../scripts/shared';
import type { Stats } from '../scripts/shared';

function Popup() {
  const [apiUrl, setApiUrl] = useState(DEFAULT_API_URL);
  const [stats, setStats] = useState<Stats>(EMPTY_STATS);

  useEffect(() => {
    void getApiUrl().then(setApiUrl);
    void getStats().then(setStats);
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'session' || !changes.stats) return;
      setStats({ ...EMPTY_STATS, ...(changes.stats.newValue as Partial<Stats>) });
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  const saveApiUrl = (value: string) => {
    setApiUrl(value);
    void chrome.storage.local.set({ apiUrl: value.trim() });
  };

  return (
    <main>
      <label>
        jobbot API
        <input
          type="url"
          value={apiUrl}
          placeholder={DEFAULT_API_URL}
          onInput={(e) => saveApiUrl(e.currentTarget.value)}
        />
      </label>
      <p>{stats.pending} waiting to be classified</p>
      <p>
        {stats.sent} sent this session: {stats.queued} queued, {stats.known} known, {stats.ghost}{' '}
        likely ghost{stats.ghost === 1 ? '' : 's'}
      </p>
      {stats.lastError && <p class="error">{stats.lastError}</p>}
    </main>
  );
}

render(<Popup />, document.body);
