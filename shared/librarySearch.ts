export const SEARCH_MAX_LIMIT = 100;
export const SEARCH_PAGE_SIZE = 30;

/** What the app's search asks for: record labels too (the API leaves them out unless named in ?types=). */
export const SEARCH_RESULT_TYPES = 'artist,album,track,label';

export type SearchResultType = 'artist' | 'album' | 'track' | 'label';
export const SEARCH_TYPES: readonly SearchResultType[] = ['artist', 'album', 'track', 'label'];
/** What a search covers when the client names nothing: labels are opt-in (older clients don't know them). */
export const DEFAULT_SEARCH_TYPES: readonly SearchResultType[] = ['artist', 'album', 'track'];

/** ?types=artist,album,track,label as a list; the default for none, or for only unknown names. */
export function parseSearchTypes(raw: unknown): readonly SearchResultType[] {
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_SEARCH_TYPES;
  const asked = raw.split(',').map(type => type.trim().toLowerCase());
  const types = SEARCH_TYPES.filter(type => asked.includes(type));
  return types.length ? types : DEFAULT_SEARCH_TYPES;
}
