import { useEffect, useState } from 'react';
import { fetchArtistTopTracks, peekArtistTopTracks, type ArtistTopTrackData, type ArtistTopTracksSource } from '../utils/externalImagery';

const emptyTracks: ArtistTopTrackData[] = [];

/** An artist's popular tracks, from Last.fm or ListenBrainz (the server picks, in the admin's order). */
export const useArtistTopTracks = (
  artistName: string,
  options?: { enabled?: boolean; limit?: number; artistId?: string }
) => {
  const enabled = options?.enabled !== false;
  const limit = options?.limit ?? 25;
  const artistId = options?.artistId;
  const eligible = enabled && !!artistName && artistName !== 'Unknown Artist';
  const [result, setResult] = useState<{
    key: string; tracks: ArtistTopTrackData[]; source: ArtistTopTracksSource | null; error?: string;
  }>();
  const key = JSON.stringify([artistName, limit, artistId || '']);

  useEffect(() => {
    if (!eligible) {
      setResult(undefined);
      return;
    }
    let active = true;
    fetchArtistTopTracks(artistName, limit, artistId).then(({ tracks, source }) => {
      if (active) setResult({ key, tracks, source });
    }).catch((err: unknown) => {
      if (active) setResult({ key, tracks: [], source: null, error: err instanceof Error ? err.message : 'Failed to load popular tracks' });
    });
    return () => {
      active = false;
    };
  }, [artistName, artistId, eligible, limit, key]);

  const current = eligible && result?.key === key ? result : undefined;
  const cached = eligible ? peekArtistTopTracks(artistName, limit, artistId) : undefined;
  return {
    tracks: cached?.tracks ?? current?.tracks ?? emptyTracks,
    source: cached?.source ?? current?.source ?? null,
    isLoading: eligible && !current && !cached,
    error: current?.error,
  };
};
