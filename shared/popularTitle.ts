/**
 * A song title reduced for matching a popularity list to library tracks:
 * case, accents, a file extension, remaster/version/edit notes, featured
 * credits and punctuation are left out. Shared so the server picks the same
 * songs the artist page shows.
 */
export function normalizePopularTitle(value: string | undefined | null): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/\s*\[[^\]]*(remaster|remastered|version|edit|mono|stereo|explicit|clean)[^\]]*\]/gi, '')
    .replace(/\s*\([^)]*(remaster|remastered|version|edit|mono|stereo|explicit|clean)[^)]*\)/gi, '')
    .replace(/\s+(feat\.?|featuring|ft\.?)\s+.+$/i, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The title with a trailing " - Remastered…" style note cut off, then normalised. */
export function normalizePopularTitleLoose(value: string | undefined | null): string {
  return normalizePopularTitle((value || '').replace(/\s*[-–—]\s*(remaster|remastered|version|edit|mono|stereo).*/i, ''));
}
