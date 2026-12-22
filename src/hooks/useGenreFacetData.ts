import { useEffect, useSyncExternalStore } from 'react';
import { usePlayerStore } from '../store';
import type { GenreFacetData } from '../utils/genreFacet';

type View = 'artists' | 'albums';

interface Entry {
  /** The store's artists or albums array the data was read for: a new one (a scan) reads it again. */
  version: unknown;
  data: GenreFacetData | null;
}

const entries: Partial<Record<View, Entry>> = {};
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

const libraryVersion = (view: View): unknown => usePlayerStore.getState()[view];

/**
 * Reads the Genre filter's data for a view, once per library version: the filter bar asks when its
 * Genre menu opens. Earlier data stays in use while a newer version loads; a failed read is tried
 * again the next time it's asked for.
 */
export function loadGenreFacetData(view: View, version: unknown = libraryVersion(view)): void {
  const entry = entries[view];
  if (entry && entry.version === version) return;
  entries[view] = { version, data: entry?.data ?? null };
  fetch(`/api/filter/genres/${view}`, { headers: { ...usePlayerStore.getState().getAuthHeader() } })
    .then(res => (res.ok ? res.json() as Promise<GenreFacetData> : Promise.reject(new Error(String(res.status)))))
    .then(data => {
      if (entries[view]?.version !== version) return;
      entries[view] = { version, data };
      notify();
    })
    .catch(() => {
      if (entries[view]?.version === version) entries[view] = { version: undefined, data: entries[view]?.data ?? null };
    });
}

/**
 * The Genre filter's data for a view, or null until the menu has asked for it. Pass the store's
 * artists or albums array where the list is filtered: once the data has been read, a new library
 * version reads it again.
 */
export function useGenreFacetData(view: View, version?: unknown): GenreFacetData | null {
  const data = useSyncExternalStore(subscribe, () => entries[view]?.data ?? null);
  useEffect(() => {
    if (version === undefined) return;
    const entry = entries[view];
    if (entry && entry.version !== version && (entry.data || entry.version !== undefined)) loadGenreFacetData(view, version);
  }, [view, version]);
  return data;
}

/** Tests only: forget what was read. */
export function resetGenreFacetData(): void {
  delete entries.artists;
  delete entries.albums;
  notify();
}
