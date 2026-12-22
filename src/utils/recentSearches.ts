import { useCallback, useSyncExternalStore } from 'react';
import { auroraApiRequest } from '../api/auroraApi';
import { addRecentSearch, normaliseRecentSearches, removeRecentSearch } from '../../shared/recentSearches';

// "Your last searches": the searches a user followed through (typed, then
// chose a result), newest first, kept by the server for the user so every
// device shows the same list (GET/POST/DELETE /api/v1/me/recent-searches).
// A change shows at once and the server's answer then settles the list; the
// list is read again each time the search opens.

type Auth = Record<string, string>;
/** auroraApiRequest unwraps `data`. */
type Answer = { searches: string[] };

const PATH = '/me/recent-searches';
/** Where the list lived before it moved to the server: sent up once, then removed. */
const legacyKey = (userId: string) => `aurora.recentSearches.${userId}`;
const EMPTY: readonly string[] = [];

const listeners = new Set<() => void>();
const cache = new Map<string, readonly string[]>();
/** Bumped by every change, so an older answer never overwrites a newer change. */
const generation = new Map<string, number>();

const read = (userId: string): readonly string[] => cache.get(userId) ?? EMPTY;

const write = (userId: string, list: readonly string[]) => {
  cache.set(userId, list);
  for (const listener of listeners) listener();
};

const bump = (userId: string) => {
  const next = (generation.get(userId) ?? 0) + 1;
  generation.set(userId, next);
  return next;
};

/** Send a change; the server's list replaces ours unless something newer happened meanwhile. */
const send = async (userId: string, auth: Auth, path: string, init: RequestInit) => {
  const mine = bump(userId);
  try {
    const answer = await auroraApiRequest<Answer>(path, auth, init);
    if (generation.get(userId) === mine) write(userId, normaliseRecentSearches(answer.searches));
  } catch {
    // Offline or refused: keep what is shown; the next open reads the server's list.
  }
};

const remember = (userId: string, auth: Auth, term: string) =>
  send(userId, auth, PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ term }) });

const takeLegacyList = (userId: string): string[] => {
  try {
    const raw = localStorage.getItem(legacyKey(userId));
    if (raw === null) return [];
    localStorage.removeItem(legacyKey(userId));
    return normaliseRecentSearches(JSON.parse(raw));
  } catch {
    return [];
  }
};

/** Read the list from the server (when the search opens). */
export const refreshRecentSearches = async (userId: string | null | undefined, auth: Auth): Promise<void> => {
  if (!userId) return;
  // A list this device kept before they moved to the server: oldest first, so the newest ends on top.
  for (const term of takeLegacyList(userId).reverse()) await remember(userId, auth, term);
  const mine = generation.get(userId) ?? 0;
  try {
    const answer = await auroraApiRequest<Answer>(PATH, auth);
    if ((generation.get(userId) ?? 0) === mine) write(userId, normaliseRecentSearches(answer.searches));
  } catch {
    // Keep what is shown.
  }
};

/** Remember a search the user followed through: first in the list, once, on every device. */
export const rememberSearch = (userId: string | null | undefined, term: string, auth: Auth): void => {
  if (!userId || !term.trim()) return;
  write(userId, addRecentSearch(read(userId), term));
  void remember(userId, auth, term.trim());
};

export const forgetSearch = (userId: string | null | undefined, term: string, auth: Auth): void => {
  if (!userId) return;
  write(userId, removeRecentSearch(read(userId), term));
  void send(userId, auth, `${PATH}?term=${encodeURIComponent(term)}`, { method: 'DELETE' });
};

export const clearRecentSearches = (userId: string | null | undefined, auth: Auth): void => {
  if (!userId) return;
  write(userId, EMPTY);
  void send(userId, auth, PATH, { method: 'DELETE' });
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
export const resetRecentSearchesCache = (): void => {
  cache.clear();
  generation.clear();
};
