// What the Hub's header shows when nothing is queued: the music most
// recently added to the library, one slide at a time. From the entity lists
// the app already holds: no requests of its own.

export interface HubSlide {
  kind: 'album' | 'artist';
  id: string;
  title: string;
  /** The album's artist; nothing for an artist. */
  artist: string | null;
  /** The small picture beside the words: the cover, or the artist's portrait. */
  art: string | null;
  /** The picture behind the header: the cover, or the artist's banner. */
  backdrop: string;
  /** When the album arrived (for an artist, their newest album). */
  addedAt: string | null;
}

interface AlbumLike {
  id: string; title?: string; name?: string; artist_name?: string; art_hash?: string | null;
  created_at?: string; is_compilation?: boolean;
}
interface ArtistLike { id: string; name?: string; image_url?: string; artwork_url?: string }

const ALBUMS = 5;
const ARTISTS = 3;
/** How far down the newest albums to look for their artists. */
const ARTIST_WINDOW = 60;

const isVariousArtists = (name: string) => /^various artists$/i.test(name.trim());

/**
 * The newest albums with a cover (five) and, between them, the artists of
 * new albums who have a picture of their own (three, not the five albums'
 * own artists, never Various Artists): album, album, artist, album, album,
 * artist, album, artist.
 */
export function buildHubNewSlides(albums: readonly AlbumLike[], artists: readonly ArtistLike[], coverUrl: (hash: string) => string): HubSlide[] {
  const newest = albums
    .filter((album) => album.created_at && !Number.isNaN(Date.parse(album.created_at)))
    .sort((a, b) => Date.parse(b.created_at!) - Date.parse(a.created_at!));

  const albumSlides: HubSlide[] = newest
    .filter((album) => album.art_hash)
    .slice(0, ALBUMS)
    .map((album) => {
      const cover = coverUrl(album.art_hash!);
      return {
        kind: 'album', id: album.id, title: album.title || album.name || 'Untitled',
        artist: album.artist_name || null, art: cover, backdrop: cover, addedAt: album.created_at ?? null,
      };
    });

  const byName = new Map(artists.filter((artist) => artist.name).map((artist) => [artist.name!.trim().toLowerCase(), artist]));
  const taken = new Set(albumSlides.map((slide) => slide.artist?.trim().toLowerCase()).filter(Boolean));
  const artistSlides: HubSlide[] = [];
  for (const album of newest.slice(0, ARTIST_WINDOW)) {
    if (artistSlides.length >= ARTISTS) break;
    const name = album.artist_name?.trim();
    if (!name || album.is_compilation || isVariousArtists(name)) continue;
    const key = name.toLowerCase();
    const artist = byName.get(key);
    const backdrop = artist?.artwork_url || artist?.image_url;
    if (!artist || !backdrop || taken.has(key)) continue;
    taken.add(key);
    artistSlides.push({
      kind: 'artist', id: artist.id, title: artist.name || name, artist: null,
      art: artist.image_url || artist.artwork_url || null, backdrop, addedAt: album.created_at ?? null,
    });
  }

  const order: Array<'album' | 'artist'> = ['album', 'album', 'artist', 'album', 'album', 'artist', 'album', 'artist'];
  const slides: HubSlide[] = [];
  const queues = { album: [...albumSlides], artist: [...artistSlides] };
  for (const kind of order) {
    const next = queues[kind].shift() ?? queues[kind === 'album' ? 'artist' : 'album'].shift();
    if (next) slides.push(next);
  }
  return slides;
}

/** "added today", "added yesterday", "added 4 days ago", "added 12 March". */
export function addedLabel(iso: string | null, now = new Date()): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return 'added today';
  if (days === 1) return 'added yesterday';
  if (days < 14) return `added ${days} days ago`;
  const sameYear = at.getFullYear() === now.getFullYear();
  return `added ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) })}`;
}
