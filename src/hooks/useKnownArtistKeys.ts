import { useMemo } from 'react';
import { usePlayerStore } from '../store/index';
import { knownArtistKeys, type KnownArtistKeys } from '../utils/artistIndex';

/**
 * The canonical-identity keys of every artist in the store. Pass into
 * `parseArtistsForDisplay` to enable artist-aware ` & ` splitting (so
 * `Tony Bennett & Lady Gaga` becomes two chips, while `Nik & Jay` stays whole
 * because the joined name is itself a known artist). Cheap to call in every
 * row: the list is gone through once, at the first name that needs it.
 */
export function useKnownArtistKeys(): KnownArtistKeys {
  const artists = usePlayerStore(state => state.artists);
  return useMemo(() => knownArtistKeys(artists), [artists]);
}
