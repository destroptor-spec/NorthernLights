import { useLastSeenV1 } from './useLastSeen';
import type { ProviderImages } from '../../shared/api/v1';

type Image = NonNullable<ProviderImages['images']>[number];

/**
 * The provider pictures for an About card's carousel: an artist's hero images
 * (`/artists/:id/hero-images`) or an album's artwork (`/albums/:id/artwork-images`).
 * Its own request once the page is open (the first per artist or album asks
 * the providers); null until it answers, and when it fails.
 */
export function useProviderImages(path: string | null): Image[] | null {
    return useProviderImagesAnswer(path).images;
}

/** The same, saying also whether the answer for `path` has come (`answered`), so a caller can wait for it. */
export function useProviderImagesAnswer(path: string | null): { images: Image[] | null; answered: boolean } {
    const { data, settled } = useLastSeenV1<ProviderImages>(path);
    return { images: data?.images ?? null, answered: !!path && (settled || data !== undefined) };
}
