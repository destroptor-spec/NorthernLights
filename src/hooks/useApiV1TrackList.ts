import { useMemo } from 'react';
import { usePlayerStore } from '../store/index';
import type { Track } from '../api/norsonaApi';
import { useLastSeenV1 } from './useLastSeen';
import { toPlayableTracks } from '../utils/playableTracks';
import type { TrackInfo } from '../utils/fileSystem';

interface ApiV1TracksState<M> {
  tracks: TrackInfo[];
  meta: M | null;
  loading: boolean;
  failure: 'missing' | 'failed' | null;
  /** The page had to wait for the tracks: let them fade in. */
  waited: boolean;
}
const NO_TRACKS: TrackInfo[] = [];

/**
 * Shared fetch for the hooks below: request an API v1 path (relative to
 * /api/v1; as last seen until it answers), split the payload into tracks and metadata, and convert the tracks
 * to playable TrackInfo exactly as the store converts playlist tracks — media
 * token and streaming quality included. `split` must be a stable reference.
 */
function useApiV1Tracks<D, M>(
  path: string | null,
  split: (data: D) => { tracks: Track[]; meta: M },
) {
  const { data, error, loading, settled, waited, retry } = useLastSeenV1<D>(path);
  const mediaAccessToken = usePlayerStore((s) => s.mediaAccessToken);
  // Built again with the answer: links made from a saved page carry the token
  // of that moment, which is the current one by then.
  const state = useMemo<ApiV1TracksState<M>>(() => {
    if (data === undefined) {
      return { tracks: NO_TRACKS, meta: null, loading, waited, failure: error ? (error.status === 404 ? 'missing' : 'failed') : null };
    }
    const { tracks, meta } = split(data);
    return { tracks: toPlayableTracks(tracks || []), meta, loading: false, waited, failure: null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, error, loading, split, waited, settled && !!mediaAccessToken]);

  // Optimistic loved-state toggles: these tracks live in component state, not
  // the store, so per-track hearts would otherwise wait for a refetch.
  const lovedOverlay = usePlayerStore((s) => s.lovedOverlay);
  const tracks = useMemo(
    () => state.tracks.map((t) => (t.id in lovedOverlay ? { ...t, isLoved: lovedOverlay[t.id] } : t)),
    [state.tracks, lovedOverlay],
  );
  return { ...state, tracks, retry };
}

const splitTrackList = (tracks: Track[]) => ({ tracks, meta: null });

/** Fetch an API v1 endpoint that returns a bare track array. Pass null to fetch nothing. */
export function useApiV1TrackList(path: string | null): { tracks: TrackInfo[]; loading: boolean } {
  const { tracks, loading } = useApiV1Tracks<Track[], null>(path, splitTrackList);
  return { tracks, loading };
}

function splitEntity<M>({ tracks, ...meta }: { tracks: Track[] } & M) {
  return { tracks, meta: meta as M };
}

/**
 * Fetch an API v1 detail endpoint shaped `{ ...entity, tracks }` (e.g.
 * `/albums/:id`, `/artists/:id`). `meta` is everything except `tracks`.
 * The v1 counterpart of useEntityTracks. Pass null to fetch nothing.
 */
export function useApiV1EntityTracks<M>(path: string | null) {
  return useApiV1Tracks<{ tracks: Track[] } & M, M>(path, splitEntity);
}
