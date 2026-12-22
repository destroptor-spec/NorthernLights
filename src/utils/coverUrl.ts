import { usePlayerStore } from '../store/index';

/** A stored cover (by its art hash), with the media token the art route needs. */
export const coverUrlFor = (artworkId: string | null | undefined): string | undefined => {
  if (!artworkId) return undefined;
  const token = usePlayerStore.getState().mediaAccessToken || '';
  return `/api/art?hash=${encodeURIComponent(artworkId)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
};
