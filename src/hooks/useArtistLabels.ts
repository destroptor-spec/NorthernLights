import { useEffect, useState } from 'react';
import type { ArtistLabels } from '../../shared/api/v1';
import { fetchArtistLabels } from '../api/labels';
import { usePlayerStore } from '../store';

export type ArtistLabel = ArtistLabels['labels'][number];

const NONE: ArtistLabel[] = [];

/**
 * An artist's record labels (GET /api/v1/artists/:id/labels), for the About
 * card's Labels block and the links in its bio. Empty until they arrive, and
 * when the request fails: the card simply has no labels then.
 */
export function useArtistLabels(artistId: string | undefined): ArtistLabel[] {
  const [state, setState] = useState<{ id: string; labels: ArtistLabel[] } | null>(null);
  useEffect(() => {
    if (!artistId) return;
    let live = true;
    fetchArtistLabels(usePlayerStore.getState().getAuthHeader(), artistId)
      .then(result => { if (live) setState({ id: artistId, labels: result.labels }); })
      .catch(() => { if (live) setState({ id: artistId, labels: [] }); });
    return () => { live = false; };
  }, [artistId]);
  return state && state.id === artistId ? state.labels : NONE;
}
