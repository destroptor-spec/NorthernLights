import { browseSectionOf, getActiveTab } from './tabRouting';

it.each([
  ['/', '/library'],
  ['/library', '/library'],
  ['/library/rays/t1', '/library'],
  ['/search', '/library'],
  ['/playlists', '/playlists'],
  ['/playlists/p1', '/playlists'],
  ['/library/genres', '/library/genres'],
  ['/library/albums', '/library/genres'],
  ['/library/artist/r1', '/library/genres'],
  ['/library/browse/style/12', '/library/genres'],
])('%s reads as the %s tab', (path, tab) => {
  expect(getActiveTab(path)).toBe(tab);
});

it.each([
  ['/library/genres', 'genres'],
  ['/library/genre/old', 'genres'],
  ['/library/browse/genre/Rock', 'genres'],
  ['/library/browse/unsorted', 'genres'],
  ['/library/label/3', 'genres'],
  ['/library/albums', 'albums'],
  ['/library/album/a1', 'albums'],
  ['/library/artists', 'artists'],
  ['/library/artist/r1', 'artists'],
  ['/library', null],
  ['/library/rays/t1', null],
  ['/playlists', null],
])('%s sits under Browse → %s', (path, section) => {
  expect(browseSectionOf(path)).toBe(section);
});
