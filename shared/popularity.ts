// What "Popular in your library" means, on artist and label pages alike.
//
// A track is popular when many of its artist's listeners play it: its score
// is the share of the artist's listeners who listened to it, weighted by how
// big the artist is. So a smaller artist's hit, played by most of their
// listeners, ranks among a bigger artist's songs that few of theirs play,
// and size still counts. On an artist page every track has the same artist,
// so this is simply most listeners first.
//
// Guards, per provider (their counts differ about twentyfold):
// - low counts: a track with fewer listeners than `minTrackListeners` keeps
//   its place in the list but comes after every track with enough; an
//   artist's audience counts as at least `artistFloor`, so a handful of
//   listeners can't make a 100 % share;
// - high counts: artist size grows with the logarithm of its listeners and
//   stops at `sizeCap`, so the biggest names don't drown out the rest.

export type PopularitySource = 'lastfm' | 'listenbrainz';

export interface PopularityGuards {
  minTrackListeners: number;
  artistFloor: number;
  sizeCap: number;
}

/** Last.fm counts listeners across its users; ListenBrainz has far fewer users. */
export const POPULARITY_GUARDS: Record<PopularitySource, PopularityGuards> = {
  lastfm: { minTrackListeners: 500, artistFloor: 5_000, sizeCap: 3_000_000 },
  listenbrainz: { minTrackListeners: 10, artistFloor: 100, sizeCap: 150_000 },
};

export interface PopularityInput {
  /** People who played the track. */
  listeners: number | null;
  /** Times it was played. */
  plays: number | null;
  /** The artist the track counts for: its share is of this artist's listeners. */
  artistKey: string;
  title: string;
}

export interface PopularityScore {
  /** Share of the artist's listeners who played it, weighted by the artist's size (0–1). */
  score: number;
  /** Enough listeners to say. */
  enough: boolean;
}

/**
 * The size of each artist's audience: the provider's own count when known,
 * else the most listeners any of its tracks here has (a lower bound).
 */
export function artistAudiences(items: readonly PopularityInput[], known: ReadonlyMap<string, number | null>): Map<string, number> {
  const audiences = new Map<string, number>();
  for (const item of items) {
    const own = item.listeners ?? 0;
    audiences.set(item.artistKey, Math.max(audiences.get(item.artistKey) ?? 0, own));
  }
  for (const [key, estimate] of audiences) {
    const count = known.get(key);
    if (count && count > 0) audiences.set(key, Math.max(count, estimate));
  }
  return audiences;
}

export function popularityScore(item: PopularityInput, audience: number, guards: PopularityGuards): PopularityScore {
  const listeners = item.listeners ?? 0;
  const share = Math.min(1, listeners / Math.max(audience, guards.artistFloor));
  const capped = Math.min(Math.max(audience, 0), guards.sizeCap);
  const size = Math.log10(1 + capped) / Math.log10(1 + guards.sizeCap);
  return { score: share * size, enough: listeners >= guards.minTrackListeners };
}

/** The items, most popular first (see above); ties go to more listeners, then more plays, then the title. */
export function rankByPopularity<T extends PopularityInput>(
  items: readonly T[],
  source: PopularitySource,
  knownAudiences: ReadonlyMap<string, number | null> = new Map(),
): T[] {
  const guards = POPULARITY_GUARDS[source];
  const audiences = artistAudiences(items, knownAudiences);
  const scored = items
    .filter((item) => (item.listeners ?? 0) > 0 || (item.plays ?? 0) > 0)
    .map((item) => ({ item, ...popularityScore(item, audiences.get(item.artistKey) ?? 0, guards) }));
  scored.sort((a, b) => Number(b.enough) - Number(a.enough)
    || b.score - a.score
    || (b.item.listeners ?? 0) - (a.item.listeners ?? 0)
    || (b.item.plays ?? 0) - (a.item.plays ?? 0)
    || a.item.title.localeCompare(b.item.title));
  return scored.map((entry) => entry.item);
}
