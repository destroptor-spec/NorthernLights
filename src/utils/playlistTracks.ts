import type { Playlist } from '../store';

/**
 * The playlist list carries each playlist's track count and first covers, not
 * its tracks (GET /playlists/summaries). `tracks` is there once the store has
 * loaded them (`loadPlaylistTracks`), and then says more than the summary
 * unless the list has been read again since (`tracksStale`).
 */
type PlaylistParts = Partial<Pick<Playlist, 'tracks' | 'tracksStale' | 'trackCount' | 'coverUrls'>>;

export function playlistTrackCount(playlist: PlaylistParts): number {
  if (playlist.tracks && !playlist.tracksStale) return playlist.tracks.length;
  return playlist.trackCount ?? playlist.tracks?.length ?? 0;
}

/** Up to four different covers, in playlist order. */
export function playlistCovers(playlist: PlaylistParts): string[] {
  if (playlist.coverUrls && (!playlist.tracks || playlist.tracksStale)) return playlist.coverUrls;
  const covers = new Set<string>();
  for (const track of playlist.tracks ?? []) {
    if (track.artUrl) covers.add(track.artUrl);
    if (covers.size === 4) break;
  }
  return [...covers];
}

export const trackCountLabel = (count: number): string => `${count} ${count === 1 ? 'track' : 'tracks'}`;
