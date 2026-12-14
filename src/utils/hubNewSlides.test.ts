import { addedLabel, buildHubNewSlides } from './hubNewSlides';

const cover = (hash: string) => `/api/art?hash=${hash}`;
const album = (id: string, artist: string, day: number, extra: Record<string, unknown> = {}) =>
  ({ id, title: `Album ${id}`, artist_name: artist, art_hash: `h-${id}`, created_at: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`, ...extra });

describe('the Hub header\'s new slides', () => {
  it('interleaves the five newest albums with three artists of new albums that have pictures', () => {
    const albums = [
      album('a1', 'One', 14), album('a2', 'Two', 13), album('a3', 'Three', 12), album('a4', 'Four', 11),
      album('a5', 'Five', 10), album('a6', 'Six', 9), album('a7', 'Seven', 8), album('a8', 'Eight', 7),
      album('a9', 'Nine', 6), album('a10', 'Various Artists', 5), album('nocover', 'Eleven', 15, { art_hash: null }),
    ];
    const artists = [
      { id: 'r1', name: 'One', artwork_url: 'https://x/one-banner.jpg' },
      { id: 'r6', name: 'Six', artwork_url: 'https://x/six-banner.jpg', image_url: 'https://x/six.jpg' },
      { id: 'r7', name: 'Seven' },
      { id: 'r8', name: 'eight', image_url: 'https://x/eight.jpg' },
      { id: 'r9', name: 'Nine', artwork_url: 'https://x/nine-banner.jpg' },
      { id: 'va', name: 'Various Artists', image_url: 'https://x/va.jpg' },
      { id: 'r11', name: 'Eleven', image_url: 'https://x/eleven.jpg' },
    ];
    const slides = buildHubNewSlides(albums, artists, cover);
    expect(slides.map((s) => `${s.kind}:${s.id}`)).toEqual([
      'album:a1', 'album:a2', 'artist:r11', 'album:a3', 'album:a4', 'artist:r6', 'album:a5', 'artist:r8',
    ]);
    // An album: its cover in both places. An artist: the banner behind, the portrait beside.
    expect(slides[0]).toMatchObject({ art: '/api/art?hash=h-a1', backdrop: '/api/art?hash=h-a1', artist: 'One' });
    expect(slides[5]).toMatchObject({ title: 'Six', art: 'https://x/six.jpg', backdrop: 'https://x/six-banner.jpg' });
    // Without a banner the portrait goes behind too.
    expect(slides[7]).toMatchObject({ art: 'https://x/eight.jpg', backdrop: 'https://x/eight.jpg' });
  });

  it('shows nothing for a library without added dates', () => {
    expect(buildHubNewSlides([{ id: 'a', title: 'A', art_hash: 'h' }], [], cover)).toEqual([]);
  });

  it('says when it was added', () => {
    const now = new Date('2026-12-14T12:00:00');
    expect(addedLabel('2026-12-14T08:00:00', now)).toBe('added today');
    expect(addedLabel('2026-12-13T23:00:00', now)).toBe('added yesterday');
    expect(addedLabel('2026-12-10T08:00:00', now)).toBe('added 4 days ago');
    expect(addedLabel('2026-03-12T08:00:00', now)).toBe('added 12 March');
    expect(addedLabel('2025-03-12T08:00:00', now)).toBe('added 12 March 2025');
    expect(addedLabel(null, now)).toBeNull();
  });
});
