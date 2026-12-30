import type { ArtistInfo } from '../store/index';
import { ALBUM_DEFAULT_FILTER_STATE, ARTIST_DEFAULT_FILTER_STATE, ARTIST_FACETS, type EnrichedAlbum, type FilterState } from './filterState';
import { genreFacetCounts, genreFacetLabel, matchesGenreFacet, type GenreFacetData } from './genreFacet';
import { getAlbumFacetValues, getArtistFacetValues, getFilteredAlbums, getFilteredArtists } from './libraryDerivations';

const data: GenreFacetData = {
  keys: [
    { key: 'Electronic', genre: 'Electronic', style: null },
    { key: 'Electronic---House', genre: 'Electronic', style: 'House' },
    { key: 'Rock', genre: 'Rock', style: null },
    { key: 'Rock---Pop Rock', genre: 'Rock', style: 'Pop Rock' },
    { key: 'Pop---Pop Rock', genre: 'Pop', style: 'Pop Rock' },
  ],
  members: { a1: [0, 1], a2: [2, 3], a3: [0, 2, 4] },
};

const artists: ArtistInfo[] = [
  // Provider genres no longer decide the Genre filter.
  { id: 'a1', name: 'Daft Punk', genres: 'rock' } as ArtistInfo,
  { id: 'a2', name: 'Kaiser Chiefs' } as ArtistInfo,
  { id: 'a3', name: 'Muse' } as ArtistInfo,
  { id: 'a4', name: 'Nobody Knows' } as ArtistInfo,
];
const names = (list: { name?: string; title?: string }[]) => list.map(a => a.name ?? a.title);
const withGenres = (base: FilterState, genres: string[]): FilterState => ({ ...base, facets: { genre: genres } });

describe('Genre filter: Norsona\'s genres and styles', () => {
  it('counts each genre and style among the items listed', () => {
    expect(genreFacetCounts(artists.slice(0, 2), data)).toEqual([
      { value: 'Electronic', count: 1 }, { value: 'Electronic---House', count: 1 },
      { value: 'Rock', count: 1 }, { value: 'Rock---Pop Rock', count: 1 },
    ]);
    expect(genreFacetCounts(artists, null)).toEqual([]);
    const genreIndex = ARTIST_FACETS.findIndex(f => f.key === 'genre');
    expect(getArtistFacetValues(artists, data)[genreIndex]).toContainEqual({ value: 'Electronic', count: 2 });
  });

  it('keeps artists with any of the chosen genres or styles', () => {
    expect(names(getFilteredArtists(artists, withGenres(ARTIST_DEFAULT_FILTER_STATE, ['Electronic---House']), data))).toEqual(['Daft Punk']);
    expect(names(getFilteredArtists(artists, withGenres(ARTIST_DEFAULT_FILTER_STATE, ['Rock', 'Electronic---House']), data)))
      .toEqual(['Daft Punk', 'Kaiser Chiefs', 'Muse']);
    // A style name in two genres is two styles.
    expect(names(getFilteredArtists(artists, withGenres(ARTIST_DEFAULT_FILTER_STATE, ['Pop---Pop Rock']), data))).toEqual(['Muse']);
    expect(matchesGenreFacet('a4', ['Rock'], data)).toBe(false);
  });

  it('filters nothing out before the data arrives', () => {
    expect(getFilteredArtists(artists, withGenres(ARTIST_DEFAULT_FILTER_STATE, ['Rock']), null)).toHaveLength(4);
  });

  it('albums too, by their own id', () => {
    const albums = [{ id: 'a1', title: 'Discovery' }, { id: 'x', title: 'Other' }] as unknown as EnrichedAlbum[];
    expect(names(getFilteredAlbums(albums, withGenres(ALBUM_DEFAULT_FILTER_STATE, ['Electronic']), data))).toEqual(['Discovery']);
    expect(getAlbumFacetValues(albums, data)[0]).toContainEqual({ value: 'Electronic---House', count: 1 });
  });

  it('a chosen style reads as its name', () => {
    expect(genreFacetLabel('Electronic---House')).toBe('House');
    expect(genreFacetLabel('Funk / Soul')).toBe('Funk / Soul');
  });
});
