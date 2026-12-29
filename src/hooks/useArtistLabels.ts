import type { ArtistLabels } from '../../shared/api/v1';
import { useLastSeenV1 } from './useLastSeen';

export type ArtistLabel = ArtistLabels['labels'][number];

const NONE: ArtistLabel[] = [];

/**
 * An artist's record labels (GET /api/v1/artists/:id/labels), for the About
 * card's Labels block and the links in its bio. Empty until they arrive, and
 * when the request fails: the card simply has no labels then.
 */
export function useArtistLabels(artistId: string | undefined): ArtistLabel[] {
  const { data } = useLastSeenV1<ArtistLabels>(artistId ? `/artists/${encodeURIComponent(artistId)}/labels` : null);
  return data?.labels ?? NONE;
}
