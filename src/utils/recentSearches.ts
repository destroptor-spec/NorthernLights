import { useCallback, useSyncExternalStore } from 'react';

// The searches a user followed through (typed, then chose a result), newest
// first, kept on this device per user (localStorage): nothing leaves it.

const MAX_RECENT = 8;
const keyFor = (userId: string) => `aurora.recentSearches.${userId}`;
const EMPTY: readonly string[] = [];

const listeners = new Set<() => void>();
const cache = new Map<string, readonly string[]>();

const read = (userId: string): readonly string[] => {
  const cached = cache.get(userId);
  if (cached) return cached;
  let list: readonly string[] = EMPTY;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(keyFor(userId)) || '[]');
    if (Array.isArray(parsed)) list = parsed.filter((term): term is string => typeof term === 'string' && term.trim() !== '').slice(0, MAX_RECENT);
  } catch { /* unreadable: start afresh */ }
  cache.set(userId, list);
  return list;
};

const write = (userId: string, list: readonly string[]) => {
  cache.set(userId, list);
  try {
    if (list.length) localStorage.setItem(keyFor(userId), JSON.stringify(list));
    else localStorage.removeItem(keyFor(userId));
  } catch { /* storage full or off: keep it for this session */ }
  for (const listener of listeners) listener();
};

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

/** Remember a search the user followed through: first in the list, once. */
export const rememberSearch = (userId: string | null | undefined, term: string): void => {
  const clean = term.trim().replace(/\s+/g, ' ');
  if (!userId || !clean) return;
  write(userId, [clean, ...read(userId).filter(old => !same(old, clean))].slice(0, MAX_RECENT));
};

export const forgetSearch = (userId: string | null | undefined, term: string): void => {
  if (!userId) return;
  write(userId, read(userId).filter(old => old !== term));
};

export const clearRecentSearches = (userId: string | null | undefined): void => {
  if (userId) write(userId, EMPTY);
};

/** This user's recent searches, newest first; follows changes from anywhere in the app. */
export const useRecentSearches = (userId: string | null | undefined): readonly string[] => {
  const subscribe = useCallback((onChange: () => void) => {
    listeners.add(onChange);
    return () => { listeners.delete(onChange); };
  }, []);
  const snapshot = useCallback(() => (userId ? read(userId) : EMPTY), [userId]);
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
};

/** For tests: forget what was read. */
export const resetRecentSearchesCache = (): void => { cache.clear(); };
