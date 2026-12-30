import React, { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { usePlayerStore } from '../../store/index';
import { AlbumCard, AlbumCardSkeleton } from './AlbumCard';
import { ArtistInitial } from './ArtistInitial';
import { useExternalImage } from '../../hooks/useExternalImage';
import { FilterBar } from './FilterBar';
import { QueryBuilderModal } from './QueryBuilderModal';
import {
  hasActiveFilters,
  QueryGroup,
  ALBUM_DEFAULT_FILTER_STATE,
} from '../../utils/filterState';
import type { ArtistInfo } from '../../store/index';
import { prefetchArtistDetail } from '../../utils/routePrefetch';
import type { ArtistHeroState } from '../../utils/heroState';
import { VirtualizedCardGrid } from './VirtualizedCardGrid';
import { useGenreFacetData } from '../../hooks/useGenreFacetData';
import {
  getTracksByAlbumAndGenres,
  getEnrichedAlbums,
  getArtistFacetValues,
  getAlbumFacetValues,
  getFilteredArtists,
  getFilteredAlbums,
} from '../../utils/libraryDerivations';
import { CoverImg } from '../CoverImg';
import { prefetchV1 } from '../../hooks/useLastSeen';

const ArtistCardSkeleton: React.FC = () => (
    <div className="flex flex-col items-center wait-block">
        <div className="w-full aspect-square rounded-full bg-[var(--color-surface-variant)] mb-4" />
        <div className="h-4 w-3/4 rounded bg-[var(--color-surface-variant)]" />
    </div>
);

const ArtistLink: React.FC<{ to: string; state: ArtistHeroState; children: React.ReactNode }> = ({ to, state, children }) => {
    return (
        <Link
            to={to}
            state={state}
            className="no-underline"
            onPointerEnter={prefetchArtistDetail}
            onPointerDown={() => {
                void prefetchArtistDetail();
                prefetchV1(to.replace('/library', '').replace('/artist/', '/artists/'));
            }}
            onFocus={prefetchArtistDetail}
        >
            {children}
        </Link>
    );
};

// Presentational + memoized: renders the already-loaded cached artist image
// (from the entity row) or a letter placeholder. It does NOT fetch per card —
// previously each visible card fired a full `useArtistData` request (image +
// bio + tags, 200ms-debounced) on scroll, flooding the rate-limited provider
// proxy and re-rendering constantly, which made the mobile grid janky. The
// external image is fetched/cached lazily when the artist's detail page is
// opened; the grid just shows whatever's already cached, plus initials.
const ArtistCard = React.memo(function ArtistCard({ artist, imageUrl }: { artist: string; imageUrl?: string }) {
    return (
        <div className="card-press artist-card group flex flex-col items-center cursor-pointer transition-transform duration-300 hover:scale-105">
            <div className="w-full aspect-square rounded-full overflow-hidden shadow-[var(--shadow-sm)] border-4 border-[var(--glass-border)] bg-[var(--glass-bg)] mb-4 flex items-center justify-center transition-ui duration-300 group-hover:border-[var(--color-primary)] group-hover:shadow-[var(--shadow-md)]">
                {imageUrl ? (
                    <CoverImg src={imageUrl} alt={artist} loading="lazy" decoding="async" className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-110" />
                ) : (
                    <ArtistInitial name={artist} className="text-4xl md:text-5xl text-[var(--color-primary)] opacity-50 group-hover:opacity-100 transition-opacity" />
                )}
            </div>
            <div className="font-bold text-base md:text-lg text-center text-[var(--color-text-primary)] group-hover:text-[var(--color-primary)] transition-colors truncate w-full px-2">{artist}</div>
        </div>
    );
});

const GRID_SKELETON_COUNT = 12;

export const LibraryHome: React.FC<{ section?: 'artists' | 'albums' }> = ({ section }) => {
    const library = usePlayerStore(state => state.library);
    const isLibraryLoading = usePlayerStore(state => state.isLibraryLoading);
    const libraryError = usePlayerStore(state => state.libraryError);
    const artistEntities = usePlayerStore(state => state.artists);
    const albumEntities = usePlayerStore(state => state.albums);
    const setPlaylist = usePlayerStore(state => state.setPlaylist);
    const artistFilters = usePlayerStore(state => state.artistFilters);
    const albumFilters = usePlayerStore(state => state.albumFilters);
    const setArtistFilters = usePlayerStore(state => state.setArtistFilters);
    const setAlbumFilters = usePlayerStore(state => state.setAlbumFilters);
    const setArtistQueryResultIds = usePlayerStore(state => state.setArtistQueryResultIds);
    const setAlbumQueryResultIds = usePlayerStore(state => state.setAlbumQueryResultIds);
    const mediaAccessToken = usePlayerStore(state => state.mediaAccessToken);
    const authToken = usePlayerStore(state => state.authToken);

    // Build a LOCAL cover URL from the album's representative art_hash (from
    // getAllAlbums). Lets cards show embedded art without the full track list,
    // so they don't fall back to the rate-limited external art proxy.
    const artHashUrl = useCallback((album: { art_hash?: string | null }) => {
        if (!album.art_hash) return undefined;
        const token = mediaAccessToken || '';
        return `/api/art?hash=${album.art_hash}${token ? `&token=${token}` : ''}`;
    }, [mediaAccessToken, authToken]);

    const pageRef = useRef<HTMLDivElement>(null);
    const [queryBuilderOpen, setQueryBuilderOpen] = useState(false);
    const [queryBuilderView, setQueryBuilderView] = useState<'artists' | 'albums'>('artists');

    // These derivations are memoized at module scope (keyed by the underlying
    // store array references) so navigating away and back to the library
    // doesn't recompute whole-library passes. The useMemo here is just a
    // per-render guard; the real cache survives route unmount. See
    // utils/libraryDerivations.ts.
    const { tracksByAlbum } = useMemo(() => getTracksByAlbumAndGenres(library), [library]);

    const enrichedAlbums = useMemo(
        () => getEnrichedAlbums(albumEntities, library),
        [albumEntities, library]
    );

    // The Genre filter's genres and styles: read when its menu first opens, again after a scan.
    const artistGenres = useGenreFacetData('artists', artistEntities);
    const albumGenres = useGenreFacetData('albums', albumEntities);

    const artistFacetValues = useMemo(
        () => getArtistFacetValues(artistEntities, artistGenres),
        [artistEntities, artistGenres]
    );

    const albumFacetValues = useMemo(
        () => getAlbumFacetValues(enrichedAlbums, albumGenres),
        [enrichedAlbums, albumGenres]
    );

    // Module-scope memos (see libraryDerivations) so the filter+sort pass
    // survives route unmount/remount instead of re-running on every navigation.
    const filteredArtists = useMemo(
        () => getFilteredArtists(artistEntities, artistFilters, artistGenres),
        [artistEntities, artistFilters, artistGenres]
    );

    const filteredAlbums = useMemo(
        () => getFilteredAlbums(enrichedAlbums, albumFilters, albumGenres),
        [enrichedAlbums, albumFilters, albumGenres]
    );

    const handleOpenQueryBuilder = useCallback((view: 'artists' | 'albums') => {
        setQueryBuilderView(view);
        setQueryBuilderOpen(true);
    }, []);

    const handleApplyQuery = useCallback(async (groups: QueryGroup[]) => {
        const view = queryBuilderView;
        // Nothing left to ask: the query is cleared.
        if (groups.length === 0) {
            const store = usePlayerStore.getState();
            if (view === 'artists') store.setArtistFilters({ ...artistFilters, queryGroups: null, queryResultIds: null });
            else store.setAlbumFilters({ ...albumFilters, queryGroups: null, queryResultIds: null });
            return;
        }
        const authHeaders = usePlayerStore.getState().getAuthHeader();
        try {
            const res = await fetch(`/api/filter/${view}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({ groups }),
            });
            if (!res.ok) {
                let message = `Query filter failed (${res.status})`;
                try {
                    const err = await res.json();
                    if (err?.error) message = err.error;
                } catch { /* response wasn't JSON */ }
                usePlayerStore.getState().addToast?.(message, 'error');
                return;
            }
            const data = await res.json();
            if (view === 'artists') {
                usePlayerStore.getState().setArtistFilters({
                    ...artistFilters,
                    queryGroups: groups,
                    queryResultIds: data.ids,
                });
            } else {
                usePlayerStore.getState().setAlbumFilters({
                    ...albumFilters,
                    queryGroups: groups,
                    queryResultIds: data.ids,
                });
            }
        } catch {
            usePlayerStore.getState().addToast?.('Query filter failed', 'error');
        }
    }, [queryBuilderView, artistFilters, albumFilters]);

    const showAlbums = !section || section === 'albums';
    const showArtists = section === 'artists';

    // Lists arrive independently. Keep this section's skeleton until its own
    // data arrives; another section's first page does not make this one ready.
    const hasEntities = showArtists ? artistEntities.length > 0 : albumEntities.length > 0;

    if (isLibraryLoading && !hasEntities) {
        return (
            <div className="library-home page-container" ref={pageRef}>
                <div className="library-sections">
                    {showAlbums && (
                        <section className="library-section mb-8 md:mb-12">
                            {/* Render the real FilterBar (empty facets while loading) so the
                                grid starts at its final Y — otherwise it appears on the real
                                view and shifts everything down (a CLS the user can see). */}
                            <FilterBar
                                view="albums"
                                filterState={albumFilters}
                                onFilterChange={setAlbumFilters}
                                onOpenQueryBuilder={() => handleOpenQueryBuilder('albums')}
                                facetValues={albumFacetValues}
                            />
                            <div className="album-grid">
                                {Array.from({ length: GRID_SKELETON_COUNT }).map((_, i) => (
                                    <AlbumCardSkeleton key={i} />
                                ))}
                            </div>
                        </section>
                    )}
                    {showArtists && (
                        <section className="library-section mb-8 md:mb-12">
                            <FilterBar
                                view="artists"
                                filterState={artistFilters}
                                onFilterChange={setArtistFilters}
                                onOpenQueryBuilder={() => handleOpenQueryBuilder('artists')}
                                facetValues={artistFacetValues}
                            />
                            <div className="artist-grid">
                                {Array.from({ length: GRID_SKELETON_COUNT }).map((_, i) => (
                                    <ArtistCardSkeleton key={i} />
                                ))}
                            </div>
                        </section>
                    )}
                </div>
            </div>
        );
    }

    // A failed load with an empty library must not look identical to a genuinely
    // empty library (which renders nothing). Show the error + a Retry instead.
    if (!hasEntities && libraryError) {
        return (
            <div className="library-home page-container">
                <div className="flex flex-col items-center justify-center py-24 text-center gap-4">
                    <p className="text-[var(--color-text)] font-medium">{libraryError}</p>
                    <p className="text-[var(--color-text-muted)] text-sm max-w-sm">
                        Your library may still be there — this is usually a temporary connection issue.
                    </p>
                    <button
                        onClick={() => { void usePlayerStore.getState().fetchLibraryFromServer(); }}
                        className="btn btn-primary"
                    >
                        Retry
                    </button>
                </div>
            </div>
        );
    }

    if (!hasEntities) {
        return null;
    }

    return (
        <div className="library-home page-container" ref={pageRef}>
            <div className="library-sections">
                {showAlbums && (
                    <section className="library-section mb-8 md:mb-12">
                        <FilterBar
                            view="albums"
                            filterState={albumFilters}
                            onFilterChange={setAlbumFilters}
                            onOpenQueryBuilder={() => handleOpenQueryBuilder('albums')}
                            facetValues={albumFacetValues}
                        />
                        {filteredAlbums.length === 0 && hasActiveFilters(albumFilters, ALBUM_DEFAULT_FILTER_STATE) ? (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <p className="text-[var(--color-text-muted)] text-sm mb-3">
                                    No albums match these filters
                                </p>
                                <button
                                    onClick={() => usePlayerStore.getState().clearAlbumFilters()}
                                    className="btn btn-ghost btn-sm"
                                >
                                    Clear filters
                                </button>
                            </div>
                        ) : (
                            <VirtualizedCardGrid
                                items={filteredAlbums as any[]}
                                getKey={(album: any) => album.id || `${album.title}::::${album.artist_name || ''}`}
                                estimatedRowHeight={(colWidth) => colWidth + 52}
                                scrollParentRef={pageRef}
                                renderItem={(album: any) => {
                                    const albumKey = `${album.title}::::${album.artist_name || ''}`;
                                    let explicitTracks = tracksByAlbum.get(albumKey) || [];
                                    if (explicitTracks.length === 0 && album.id) {
                                        explicitTracks = library.filter(t => t.albumId === album.id);
                                    }
                                    return (
                                        <AlbumCard
                                            title={album.title}
                                            artist={album.artist_name || ''}
                                            artUrl={album.image_url || artHashUrl(album) || (explicitTracks.find(t => t.artUrl)?.artUrl)}
                                            subtitle={album.artist_name || ''}
                                            onPlay={() => { if (explicitTracks.length) setPlaylist(explicitTracks, 0); }}
                                            linkTo={album.id ? `/library/album/${album.id}` : undefined}
                                            albumId={album.id || undefined}
                                            linkState={{ backLabel: 'Back to Library' }}
                                        />
                                    );
                                }}
                            />
                        )}
                    </section>
                )}

                {showArtists && (
                    <section className="library-section mb-8 md:mb-12">
                        <FilterBar
                            view="artists"
                            filterState={artistFilters}
                            onFilterChange={setArtistFilters}
                            onOpenQueryBuilder={() => handleOpenQueryBuilder('artists')}
                            facetValues={artistFacetValues}
                        />
                        {filteredArtists.length === 0 && hasActiveFilters(artistFilters) ? (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <p className="text-[var(--color-text-muted)] text-sm mb-3">
                                    No artists match these filters
                                </p>
                                <button
                                    onClick={() => usePlayerStore.getState().clearArtistFilters()}
                                    className="btn btn-ghost btn-sm"
                                >
                                    Clear filters
                                </button>
                            </div>
                        ) : (
                            <VirtualizedCardGrid
                                items={filteredArtists as any[]}
                                getKey={(entity: any) => entity.id || entity.name || ''}
                                estimatedRowHeight={(colWidth) => colWidth + 40}
                                scrollParentRef={pageRef}
                                renderItem={(entity: any) => {
                                    const artistName = entity.name || '';
                                    if (!entity.id) return <ArtistCard artist={artistName} />;
                                    const artistHref = `/library/artist/${entity.id}`;
                                    const artistHero: ArtistHeroState = {
                                        kind: 'artist',
                                        name: artistName,
                                        // Not artwork_url: that is the wide banner, not a portrait.
                                        imageUrl: (entity as any).image_url || undefined,
                                        backLabel: 'Back to Library',
                                    };
                                    return (
                                        <ArtistLink
                                            to={artistHref}
                                            state={artistHero}
                                        >
                                            <ArtistCard artist={artistName} imageUrl={(entity as any).image_url || (entity as any).artwork_url || undefined} />
                                        </ArtistLink>
                                    );
                                }}
                            />
                        )}
                    </section>
                )}
            </div>

            <QueryBuilderModal
                view={queryBuilderView}
                isOpen={queryBuilderOpen}
                onClose={() => setQueryBuilderOpen(false)}
                onApply={handleApplyQuery}
                initialGroups={queryBuilderView === 'artists' ? artistFilters.queryGroups : albumFilters.queryGroups}
            />
        </div>
    );
};
