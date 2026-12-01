import type { ArtistInfo, AlbumInfo } from '../store/index';
import {
  ALBUM_DEFAULT_FILTER_STATE,
  ARTIST_DEFAULT_FILTER_STATE,
  ARTIST_FACETS,
  CREDITS_FACET_KEY,
  hasActiveFilters,
  type FilterState,
} from './filterState';
import { getArtistFacetValues, getFilteredAlbums, getFilteredArtists, getEnrichedAlbums } from './libraryDerivations';

const artists: ArtistInfo[] = [
  { id: 'a1', name: 'Calvin Harris', in_library: true, credit_roles: ['producer'] },
  { id: 'a2', name: 'Rihanna', in_library: false, credit_roles: ['featured', 'writer'] },
  { id: 'a3', name: 'Max Martin', in_library: false, credit_roles: ['writer', 'producer'] },
  // An older payload without the flag still counts as an owner.
  { id: 'a4', name: 'Abba' },
];

const names = (list: ArtistInfo[]) => list.map(a => a.name);
const withFacets = (facets: FilterState['facets']): FilterState => ({ ...ARTIST_DEFAULT_FILTER_STATE, facets });

describe('Artists page: owners by default, credits on request', () => {
  it('lists only artists with music of their own', () => {
    expect(names(getFilteredArtists(artists, { ...ARTIST_DEFAULT_FILTER_STATE }))).toEqual(['Abba', 'Calvin Harris']);
  });

  it('a role on the Credits facet brings in credited artists', () => {
    expect(names(getFilteredArtists(artists, withFacets({ [CREDITS_FACET_KEY]: ['Writer'] })))).toEqual(['Max Martin', 'Rihanna']);
    expect(names(getFilteredArtists(artists, withFacets({ [CREDITS_FACET_KEY]: ['Producer'] })))).toEqual(['Calvin Harris', 'Max Martin']);
  });

  it('a "Credited as" query also lists credited artists', () => {
    const filters: FilterState = {
      ...ARTIST_DEFAULT_FILTER_STATE,
      queryGroups: [{ id: 'g', conditions: [{ metadataType: 'credit_role', operator: 'equals', value: 'featured' }] }],
      queryResultIds: ['a2'],
    };
    expect(names(getFilteredArtists(artists, filters))).toEqual(['Rihanna']);
  });

  it('other queries stay within the owners', () => {
    const filters: FilterState = {
      ...ARTIST_DEFAULT_FILTER_STATE,
      queryGroups: [{ id: 'g', conditions: [{ metadataType: 'name', operator: 'contains', value: 'a' }] }],
      queryResultIds: ['a1', 'a2', 'a3', 'a4'],
    };
    expect(names(getFilteredArtists(artists, filters))).toEqual(['Abba', 'Calvin Harris']);
  });

  it('Credits counts every artist, in credit order; other facets count the listed ones', () => {
    const values = getArtistFacetValues(artists);
    const credits = values[ARTIST_FACETS.findIndex(f => f.key === CREDITS_FACET_KEY)];
    expect(credits).toEqual([
      { value: 'Featured', count: 1 },
      { value: 'Producer', count: 2 },
      { value: 'Writer', count: 2 },
    ]);
  });
});

describe('Albums page opens on the latest added', () => {
  const albums: AlbumInfo[] = [
    { id: 'b1', title: 'Older', created_at: '2026-10-01T00:00:00Z', track_count: 1 },
    { id: 'b2', title: 'Newest', created_at: '2026-11-28T00:00:00Z', track_count: 1 },
    { id: 'b3', title: 'Middle', created_at: '2026-11-13T00:00:00Z', track_count: 1 },
  ];

  it('sorts newest first by default', () => {
    const enriched = getEnrichedAlbums(albums, []);
    expect(getFilteredAlbums(enriched, { ...ALBUM_DEFAULT_FILTER_STATE }).map(a => a.title)).toEqual(['Newest', 'Middle', 'Older']);
  });

  it('the default sort is not an active filter', () => {
    expect(hasActiveFilters(ALBUM_DEFAULT_FILTER_STATE, ALBUM_DEFAULT_FILTER_STATE)).toBe(false);
    expect(hasActiveFilters({ ...ALBUM_DEFAULT_FILTER_STATE, sort: 'name', sortDirection: 'asc' }, ALBUM_DEFAULT_FILTER_STATE)).toBe(true);
  });
});
