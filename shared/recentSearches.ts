// "Your last searches": the searches a user followed through (typed, then
// chose a result), newest first. One rule for the server, which keeps them
// per user, and the web app, which shows a change before the server answers.

export const RECENT_SEARCH_LIMIT = 8;
export const RECENT_SEARCH_MAX_LENGTH = 200;

/** A term as kept: trimmed, inner spaces folded, at most RECENT_SEARCH_MAX_LENGTH characters. */
export const cleanRecentSearch = (term: string): string =>
  term.trim().replace(/\s+/g, ' ').slice(0, RECENT_SEARCH_MAX_LENGTH);

const same = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;

/** A stored value read back as a list: strings only, cleaned, once each, at most the limit. */
export const normaliseRecentSearches = (value: unknown): string[] => {
  const list: string[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    if (typeof entry !== 'string') continue;
    const term = cleanRecentSearch(entry);
    if (term && !list.some(kept => same(kept, term))) list.push(term);
    if (list.length === RECENT_SEARCH_LIMIT) break;
  }
  return list;
};

/** The list with `term` first (an earlier spelling of it, case aside, goes). */
export const addRecentSearch = (list: readonly string[], term: string): string[] => {
  const clean = cleanRecentSearch(term);
  if (!clean) return [...list];
  return normaliseRecentSearches([clean, ...list.filter(old => !same(old, clean))]);
};

/** The list without `term` (exactly as listed). */
export const removeRecentSearch = (list: readonly string[], term: string): string[] =>
  list.filter(old => old !== term);
