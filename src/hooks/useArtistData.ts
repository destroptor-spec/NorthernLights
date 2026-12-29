import { useEffect, useState } from 'react';
import { fetchArtistData, type ArtistData } from '../utils/externalImagery';
import { usePlayerStore } from '../store/index';
import { peekSeen, readSeen, rememberSeen } from '../utils/lastSeen';

const NOTHING: ArtistData = {};

/**
 * What the providers know about an artist: as last seen (utils/lastSeen) until
 * they answer. When only the MusicBrainz id changes, the page keeps what it
 * shows until the answer for that id is here.
 */
export const useArtistData = (artistName: string, mbArtistId?: string | null, options?: { enabled?: boolean; debounceMs?: number }) => {
  const enabled = options?.enabled !== false && !!artistName && artistName !== 'Unknown Artist';
  const debounceMs = options?.debounceMs ?? 200;
  const userId = usePlayerStore((s) => s.currentUser?.id);
  const key = `artist-data\n${artistName}\n${mbArtistId ?? ''}`;
  const [state, setState] = useState<{ name: string; key: string; data?: ArtistData; settled: boolean; error?: string }>();

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let answered = false;
    const show = (data: ArtistData | undefined, settled: boolean, error?: string) =>
      setState((now) => ({ name: artistName, key, settled, error, data: data ?? (now?.name === artistName ? now.data : undefined) }));
    void readSeen<ArtistData>(userId, key).then((seen) => { if (live && !answered && seen) show(seen, false); });
    // Debounced: the id often follows the name, and one question is enough.
    const timer = setTimeout(() => {
      fetchArtistData(artistName, mbArtistId).then((data) => {
        answered = true;
        // An empty answer is also what a failed lookup gives: never kept over a real one.
        const empty = Object.keys(data).length === 0;
        if (!empty) rememberSeen(userId, key, data);
        if (live) show(empty ? undefined : data, true);
      }).catch((error: unknown) => {
        answered = true;
        if (live) show(undefined, true, error instanceof Error ? error.message : 'Failed to load artist data');
      });
    }, debounceMs);
    return () => { live = false; clearTimeout(timer); };
  }, [artistName, mbArtistId, enabled, debounceMs, key, userId]);

  const mine = enabled && state?.name === artistName ? state : undefined;
  const data = (enabled ? mine?.data ?? peekSeen<ArtistData>(userId, key) : undefined) ?? NOTHING;
  return {
    imageUrl: data.imageUrl, artworkUrl: data.artworkUrl, bio: data.bio, disambiguation: data.disambiguation,
    area: data.area, type: data.type, lifeSpan: data.lifeSpan, links: data.links, genres: data.genres,
    communityTags: data.communityTags, listeners: data.listeners, members: data.members,
    isLoading: enabled && data === NOTHING && !(mine?.key === key && mine.settled),
    error: mine?.error,
  };
};
