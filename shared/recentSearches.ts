// "Your last searches": the results a user chose from a search (an artist,
// album, track or record label), newest first. One rule for the server, which
// keeps them per user as references, and the web app, which shows a change
// before the server answers.

export const RECENT_SEARCH_TYPES = ['artist', 'album', 'track', 'label'] as const;
export type RecentSearchType = typeof RECENT_SEARCH_TYPES[number];
export type RecentSearchRef = { type: RecentSearchType; id: string };

export const RECENT_SEARCH_LIMIT = 30;
export const RECENT_SEARCH_ID_MAX_LENGTH = 512;

export const isRecentSearchType = (value: unknown): value is RecentSearchType =>
  typeof value === 'string' && (RECENT_SEARCH_TYPES as readonly string[]).includes(value);

const sameRef = (a: RecentSearchRef, b: RecentSearchRef) => a.type === b.type && a.id === b.id;

/** A stored value read back as references: valid ones only, once each, at most the limit. */
export const normaliseRecentSearches = (value: unknown): RecentSearchRef[] => {
  const list: RecentSearchRef[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    if (!entry || typeof entry !== 'object') continue;
    const { type, id } = entry as Record<string, unknown>;
    if (!isRecentSearchType(type) || typeof id !== 'string' || !id || id.length > RECENT_SEARCH_ID_MAX_LENGTH) continue;
    const ref = { type, id };
    if (!list.some(kept => sameRef(kept, ref))) list.push(ref);
    if (list.length === RECENT_SEARCH_LIMIT) break;
  }
  return list;
};

/** The list with `entry` first (an earlier pick of the same result goes), at most the limit. */
export const addRecentSearch = <T extends RecentSearchRef>(list: readonly T[], entry: T): T[] =>
  [entry, ...list.filter(old => !sameRef(old, entry))].slice(0, RECENT_SEARCH_LIMIT);

/** The list without that result. */
export const removeRecentSearch = <T extends RecentSearchRef>(list: readonly T[], ref: RecentSearchRef): T[] =>
  list.filter(old => !sameRef(old, ref));
