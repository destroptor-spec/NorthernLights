import type { PersistStorage, StorageValue } from 'zustand/middleware';

/**
 * localStorage for a persisted store, written only when a kept field changed.
 *
 * zustand saves after every `set`, whatever it changed, and the player's
 * state holds the whole queue. While casting, each status from the speaker is
 * a few `set`s; a phone that slept through an hour of them took them all at
 * once on waking, and the page stood still for as long as the saves took.
 *
 * Fields are compared by identity, so `partialize` must hand back the same
 * object for a field that is the same.
 */
export function changedStorage<S extends object>(): PersistStorage<S> {
  let kept: StorageValue<S> | null = null;
  const same = (next: StorageValue<S>) => {
    if (!kept || kept.version !== next.version) return false;
    const [before, after] = [kept.state as Record<string, unknown>, next.state as Record<string, unknown>];
    const keys = Object.keys(after);
    return keys.length === Object.keys(before).length && keys.every((key) => key in before && Object.is(before[key], after[key]));
  };
  return {
    getItem: (name) => {
      const saved = window.localStorage.getItem(name);
      return saved === null ? null : JSON.parse(saved) as StorageValue<S>;
    },
    setItem: (name, value) => {
      if (same(value)) return;
      window.localStorage.setItem(name, JSON.stringify(value));
      kept = value; // not when the write failed: the next one tries again
    },
    removeItem: (name) => {
      kept = null;
      window.localStorage.removeItem(name);
    },
  };
}

/** `work` for the last list it was given, done once per list. */
export function forSameList<T, R>(work: (list: T[]) => R[]): (list: T[]) => R[] {
  let last: { list: T[]; result: R[] } | null = null;
  return (list) => {
    if (last?.list !== list) last = { list, result: work(list) };
    return last.result;
  };
}
