import { normalizeArtistIdentityKey } from '../../shared/artistIdentity';

/**
 * What the app looks up in the whole artist list: which names are artists, and
 * where an artist's page is. A library can have tens of thousands of artists,
 * so each is worked out once per list, for everyone, and only when something
 * asks: a page or a row of a list may hold one without any cost.
 */

/** The part of a Set that `parseArtistsForDisplay` needs. */
export interface KnownArtistKeys {
  readonly size: number;
  has(key: string): boolean;
}

/** The part of a Map that finding an artist's page needs. */
export interface ArtistLinks {
  get(name: string): string | undefined;
  has(name: string): boolean;
}

interface ArtistEntry {
  id?: string;
  name?: string;
}

/** `build` runs at the first lookup in a list, and never again for that list. */
function oncePerList<T>(build: (artists: readonly ArtistEntry[]) => T): (artists: readonly ArtistEntry[]) => () => T {
  const built = new WeakMap<readonly ArtistEntry[], () => T>();
  return (artists) => {
    let get = built.get(artists);
    if (!get) {
      let value: T | undefined;
      get = () => (value ??= build(artists));
      built.set(artists, get);
    }
    return get;
  };
}

const keysOf = oncePerList((artists) => {
  const keys = new Set<string>();
  for (const artist of artists) {
    const key = normalizeArtistIdentityKey(artist.name);
    if (key) keys.add(key);
  }
  return keys;
});

const linksOf = oncePerList((artists) => {
  const links = new Map<string, string>();
  for (const artist of artists) {
    if (artist.id) setArtistLink(links, artist.name, `/library/artist/${encodeURIComponent(artist.id)}`);
  }
  return links;
});

export function setArtistLink(links: Map<string, string>, name: string | undefined, path: string): void {
  const cleanName = name?.trim();
  if (!cleanName) return;
  links.set(cleanName.toLowerCase(), path);
  const identityKey = normalizeArtistIdentityKey(cleanName);
  if (identityKey) links.set(identityKey, path);
}

export function knownArtistKeys(artists: readonly ArtistEntry[]): KnownArtistKeys {
  const keys = keysOf(artists);
  return { size: artists.length, has: (key) => keys().has(key) };
}

export function artistLinks(artists: readonly ArtistEntry[]): ArtistLinks {
  const links = linksOf(artists);
  return { get: (name) => links().get(name), has: (name) => links().has(name) };
}
