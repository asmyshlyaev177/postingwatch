import { useCallback, useState } from 'react';

const READ_KEY = 'postingwatch:read';

// Read state is this browser's only: the server never hears which rows were opened.
function loadRead(): Set<number> {
  try {
    const raw = localStorage.getItem(READ_KEY);
    return new Set(raw ? (JSON.parse(raw) as number[]) : []);
  } catch {
    return new Set();
  }
}

export function useReadIds() {
  const [read, setRead] = useState<Set<number>>(loadRead);
  const markRead = useCallback((id: number) => {
    setRead((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev).add(id);
      try {
        localStorage.setItem(READ_KEY, JSON.stringify([...next]));
      } catch {
        // storage full or blocked: the row still reads as opened until reload
      }
      return next;
    });
  }, []);
  const isRead = useCallback((id: number) => read.has(id), [read]);
  return { isRead, markRead };
}
