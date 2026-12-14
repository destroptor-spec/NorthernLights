import { useMemo, useRef } from 'react';
import { usePlayerStore } from '../store';
import { useProviderImagesAnswer } from './useProviderImages';
import { proxyImageUrl } from '../utils/externalImagery';

/**
 * A wide picture of an artist to sit behind something as its background: one
 * of the artist's banner and fanart backgrounds (GET /artists/:id/hero-images,
 * the artist page's pictures, kept 90 days on the server), picked at random
 * once per artist, so a new song by the same artist keeps it. When there
 * are none, the banner stored on the artist. While a new artist's pictures
 * are on their way the last picture stays, so the background changes once,
 * straight to the new pick. Never an album cover; null when the artist has
 * no wide picture.
 */
export function useArtistBackdrop(artistId: string | null | undefined): string | null {
    const artists = usePlayerStore((s) => s.artists);
    const stored = useMemo(
        () => (artistId ? artists.find((a) => a.id === artistId)?.artwork_url || null : null),
        [artists, artistId],
    );
    const { images, answered } = useProviderImagesAnswer(artistId ? `/artists/${encodeURIComponent(artistId)}/hero-images` : null);
    // Keyed on the URLs themselves, so the same set (a new song by the same artist) keeps its pick.
    const key = (images ?? []).map((image) => image.url).join('\n');
    const picked = useMemo(() => {
        const urls = key ? key.split('\n') : [];
        return urls.length ? proxyImageUrl(urls[Math.floor(Math.random() * urls.length)]) : null;
    }, [key]);
    const last = useRef<string | null>(null);
    if (!artistId) last.current = null;
    else if (answered) last.current = picked ?? stored;
    return last.current;
}
