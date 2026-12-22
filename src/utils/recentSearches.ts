import { useCallback, useSyncExternalStore } from 'react';
import { auroraApiRequest } from '../api/auroraApi';
import type { RecentSearch } from '../../shared/api/v1';
import { addRecentSearch, removeRecentSearch, type RecentSearchRef } from '../../shared/recentSearches';
import { toPlayableTracks } from './playableTracks';
import { coverUrlFor } from './coverUrl';
import type { TrackInfo } from './fileSystem';

// "Your last searches": the results a user chose from a search (an artist,
// album, track or record label), newest first, at most 30, kept by the server
// for the user so every device shows the same list
// (GET/POST/DELETE /api/v1/me/recent-searches). A change shows at once and
// the server's answer then settles the list; the list is read again each time
// the search opens.

/** A last search as the search shows it: the same shapes as its result rows. */
export type RecentSearchEntry =
  | { type: 'artist'; id: string; name: string; imageUrl?: string }
  | { type: 'album'; id: string; title: string; artist: string; artUrl?: string }
  | { type: 'track'; id: string; track: TrackInfo }
  | { type: 'label'; id: string; name: string };

type Auth = Record<string, string>;
/** auroraApiRequest unwraps `data`. */
type Answer = { searches: RecentSearch[] };

const PATH = '/me/recent-searches';
/** The typed words this device kept for a few hours before the list moved to the server. */
const legacyKey = (userId: string) => `aurora.recentSearches.${userId}`;
const EMPTY: readonly RecentSearchEntry[] = [];

/** A result from the server, as the search shows it. */
export const toRecentSearchEntry = (entry: RecentSearch): RecentSearchEntry | null => {
  switch (entry.type) {
    case 'artist': return { type: 'artist', id: entry.item.id, name: entry.item.name, imageUrl: entry.item.imageUrl || entry.item.artworkUrl || undefined };
    case 'album': return {
      type: 'album', id: entry.item.id, title: entry.item.title || 'Unknown Album', artist: entry.item.artistName || 'Unknown Artist',
      artUrl: coverUrlFor(entry.item.artworkId) || entry.item.imageUrl || undefined,
    };
    case 'track': { const [track] = toPlayableTracks([entry.item]); return track ? { type: 'track', id: track.id, track } : null; }
    case 'label': return { type: 'label', id: entry.item.id, name: entry.item.name };
    default: return null;
  }
};

const listeners = new Set<() => void>();
const cache = new Map<string, readonly RecentSearchEntry[]>();
/** Bumped by every change, so an older answer never overwrites a newer change. */
const generation = new Map<string, number>();

const read = (userId: string): readonly RecentSearchEntry[] => cache.get(userId) ?? EMPTY;

const write = (userId: string, list: readonly RecentSearchEntry[]) => {
  cache.set(userId, list);
  for (const listener of listeners) listener();
};

/** The server's list as rows; an entry that can't be read is left out, not the whole list. */
const fromAnswer = (answer: Answer) => (answer.searches || []).flatMap((entry) => {
  try {
    const row = toRecentSearchEntry(entry);
    return row ? [row] : [];
  } catch {
    return [];
  }
});

/** Send a change; the server's list replaces ours unless something newer happened meanwhile. */
const send = async (userId: string, auth: Auth, path: string, init: RequestInit) => {
  const mine = (generation.get(userId) ?? 0) + 1;
  generation.set(userId, mine);
  try {
    const answer = await auroraApiRequest<Answer>(path, auth, init);
    if (generation.get(userId) === mine) write(userId, fromAnswer(answer));
  } catch {
    // Offline or refused: keep what is shown; the next open reads the server's list.
  }
};

/** Read the list from the server (when the search opens). */
export const refreshRecentSearches = async (userId: string | null | undefined, auth: Auth): Promise<void> => {
  if (!userId) return;
  try { localStorage.removeItem(legacyKey(userId)); } catch { /* storage off */ }
  const mine = generation.get(userId) ?? 0;
  try {
    const answer = await auroraApiRequest<Answer>(PATH, auth);
    if ((generation.get(userId) ?? 0) === mine) write(userId, fromAnswer(answer));
  } catch {
    // Keep what is shown.
  }
};

/** Remember a result the user chose from a search: first in the list, once, on every device. */
export const rememberSearch = (userId: string | null | undefined, entry: RecentSearchEntry, auth: Auth): void => {
  if (!userId || !entry.id) return;
  write(userId, addRecentSearch(read(userId), entry));
  void send(userId, auth, PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: entry.type, id: entry.id }) });
};

export const forgetSearch = (userId: string | null | undefined, ref: RecentSearchRef, auth: Auth): void => {
  if (!userId) return;
  write(userId, removeRecentSearch(read(userId), ref));
  void send(userId, auth, `${PATH}?type=${encodeURIComponent(ref.type)}&id=${encodeURIComponent(ref.id)}`, { method: 'DELETE' });
};

export const clearRecentSearches = (userId: string | null | undefined, auth: Auth): void => {
  if (!userId) return;
  write(userId, EMPTY);
  void send(userId, auth, PATH, { method: 'DELETE' });
};

/** This user's last searches, newest first; follows changes from anywhere in the app. */
export const useRecentSearches = (userId: string | null | undefined): readonly RecentSearchEntry[] => {
  const subscribe = useCallback((onChange: () => void) => {
    listeners.add(onChange);
    return () => { listeners.delete(onChange); };
  }, []);
  const snapshot = useCallback(() => (userId ? read(userId) : EMPTY), [userId]);
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
};

/** An artist link inside a result (`/library/artist/<id>`) as a last search, or null for any other link. */
export const artistEntryFromLink = (link: string | null | undefined, name: string): RecentSearchEntry | null => {
  const match = link?.match(/^\/library\/artist\/([^/?#]+)/);
  return match ? { type: 'artist', id: decodeURIComponent(match[1]), name } : null;
};

/** For tests: forget what was read. */
export const resetRecentSearchesCache = (): void => {
  cache.clear();
  generation.clear();
};
