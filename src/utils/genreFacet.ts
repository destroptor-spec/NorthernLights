/**
 * The Artists and Albums Genre filter: Norsona's genres and styles (the fused profiles, as Genre
 * Browse and the Advanced query's Genre and Style fields have them), from GET /api/filter/genres/:view.
 * A genre's key is its name ("Electronic"); a style's is its label ("Electronic---House").
 */

export interface GenreFacetKey {
  key: string;
  genre: string;
  /** The style's name; null for the genre itself. */
  style: string | null;
}

export interface GenreFacetData {
  keys: GenreFacetKey[];
  /** Artist or album id → indexes into `keys`. */
  members: Record<string, number[]>;
}

/** Each genre and style with how many of `items` have it; none before the data arrives. */
export function genreFacetCounts(items: { id: string }[], data: GenreFacetData | null | undefined): { value: string; count: number }[] {
  if (!data) return [];
  const counts = new Array<number>(data.keys.length).fill(0);
  for (const item of items) {
    const at = data.members[item.id];
    if (at) for (const i of at) counts[i]++;
  }
  return data.keys.map((k, i) => ({ value: k.key, count: counts[i] })).filter(v => v.count > 0);
}

/** Whether an artist or album has any of the chosen genres or styles. */
export function matchesGenreFacet(id: string, selected: string[], data: GenreFacetData): boolean {
  const at = data.members[id];
  return !!at && at.some(i => selected.includes(data.keys[i].key));
}

/** What a chosen key reads as: the style's name, or the genre's. */
export const genreFacetLabel = (key: string): string => {
  const cut = key.indexOf('---');
  return cut === -1 ? key : key.slice(cut + 3);
};
