import { useMemo } from 'react';
import { useLastSeenJson } from './useLastSeen';
import { usePlayerStore } from '../store/index';
import type { TrackInfo } from '../utils/fileSystem';

interface EntityTracksState<M> {
  /** Hydrated tracks for the entity (stream/art URLs built). */
  tracks: TrackInfo[];
  /** Entity metadata returned alongside `tracks` (everything except `tracks`). */
  meta: M | null;
  loading: boolean;
}

/**
 * Fetches `{ ...meta, tracks }` from a per-entity endpoint (e.g.
 * `/api/artists/:id/appears-on`) and hydrates the tracks with stream/art
 * URLs. Replaces filtering the in-memory `library` array in detail views.
 */
export function useEntityTracks<M = Record<string, unknown>>(path: string | null): EntityTracksState<M> {
  const { data, loading } = useLastSeenJson<{ tracks?: TrackInfo[] }>(path);
  const state = useMemo<EntityTracksState<M>>(() => {
    if (!data) return { tracks: [], meta: null, loading };
    const { tracks: rawTracks, ...meta } = data;
    return { tracks: usePlayerStore.getState().hydrateTracks(rawTracks || []), meta: meta as M, loading: false };
  }, [data, loading]);

  // Apply optimistic loved-state toggles so per-track hearts update without a
  // refetch (these tracks live in component state, not the store).
  const lovedOverlay = usePlayerStore((s) => s.lovedOverlay);
  const tracks = useMemo(
    () => state.tracks.map((t) => (t.id in lovedOverlay ? { ...t, isLoved: lovedOverlay[t.id] } : t)),
    [state.tracks, lovedOverlay],
  );

  return { ...state, tracks };
}
