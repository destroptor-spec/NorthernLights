// Which nav tab a pathname belongs to. Shared by the mobile and desktop tab
// bars so the two stay in lockstep.

/** Browse's three views: Genres (where Browse opens), Albums and Artists. */
export type BrowseSection = 'genres' | 'albums' | 'artists';

export const BROWSE_PATHS: Record<BrowseSection, string> = {
  genres: '/library/genres',
  albums: '/library/albums',
  artists: '/library/artists',
};

/** The Browse view a page sits under, or null outside Browse. Detail pages count as their list's view. */
export const browseSectionOf = (path: string): BrowseSection | null => {
  if (path.startsWith('/library/artist')) return 'artists';
  if (path.startsWith('/library/album')) return 'albums';
  if (path.startsWith('/library/genre') || path.startsWith('/library/browse/') || path.startsWith('/library/label/')) return 'genres';
  return null;
};

/** The nav tab a pathname reads as: Hub, Playlists, Browse (by Browse's path, Genres) or Search. */
export const getActiveTab = (path: string): string => {
  if (path.startsWith('/playlists')) return '/playlists';
  if (path === '/search') return '/search';
  if (browseSectionOf(path)) return BROWSE_PATHS.genres;
  return '/library';
};
