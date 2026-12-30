import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Building2, Disc3, MoreHorizontal, Music2, Play, RefreshCw, Search, UserRound } from 'lucide-react';
import { Link, useNavigate, useSearchParams, type NavigateOptions, type To } from 'react-router-dom';
import { artistEntryFromLink, rememberSearch, type RecentSearchEntry } from '../utils/recentSearches';
import { coverUrlFor } from '../utils/coverUrl';
import { usePlayerStore } from '../store';
import { TrackInfo } from '../utils/fileSystem';
import { NorsonaApiError, norsonaApiRequest, type AlbumSummary, type ArtistSummary, type Track } from '../api/norsonaApi';
import { searchRecordingDetails } from '../utils/searchRecordingDetails';
import { SEARCH_PAGE_SIZE, SEARCH_RESULT_TYPES } from '../../shared/librarySearch';
import { toPlayableTracks } from '../utils/playableTracks';
import { prefetchAlbumDetail, prefetchArtistDetail } from '../utils/routePrefetch';
import { AlbumArt } from './AlbumArt';
import { ArtistInitial } from './library/ArtistInitial';
import { useKnownArtistKeys } from '../hooks/useKnownArtistKeys';
import { labelPath } from '../api/labels';
import { useContextMenuTrigger } from '../hooks/useContextMenuTrigger';
import { getTrackArtistDisplayNames, resolveArtistLink, resolveTrackArtistLink } from '../utils/artistLinks';
import { artistLinks, type ArtistLinks, type KnownArtistKeys } from '../utils/artistIndex';

type RankedResultType = 'artist' | 'album' | 'track' | 'label';

interface LabelResultItem { id: string; name: string }

/** GET /api/v1/search/ranked: items are v1 DTOs. */
type RankedApiResult =
    | { type: 'artist'; relevance: number; item: ArtistSummary }
    | { type: 'album'; relevance: number; item: AlbumSummary }
    | { type: 'track'; relevance: number; item: Track }
    | { type: 'label'; relevance: number; item: LabelResultItem };

interface RankedApiResponse {
    results: RankedApiResult[];
    nextCursor: string | null;
}

interface ArtistResultItem {
    id: string;
    name: string;
    image_url?: string | null;
}

interface AlbumResultItem {
    id: string;
    title?: string | null;
    artist_name?: string | null;
    image_url?: string | null;
}

type RankedResult =
    | { type: 'artist'; relevance: number; item: ArtistResultItem }
    | { type: 'album'; relevance: number; item: AlbumResultItem }
    | { type: 'track'; relevance: number; item: TrackInfo }
    | { type: 'label'; relevance: number; item: LabelResultItem };

function getResultKey(result: RankedResult): string {
    return `${result.type}:${result.item.id}`;
}

/**
 * Convert v1 ranked hits into the page's own result shapes, which the
 * rendering below was written against: tracks become playable TrackInfo,
 * artists and albums keep the snake_case fields the cards read.
 */
export function hydrateRankedResults(
    rows: RankedApiResult[],
    toTracks: (tracks: Track[]) => TrackInfo[] = toPlayableTracks,
): RankedResult[] {
    const results: RankedResult[] = [];

    for (const row of rows) {
        if (!row || !row.item || typeof row.item.id !== 'string') continue;
        if (row.type === 'track') {
            const track = toTracks([row.item])[0];
            if (track) results.push({ type: 'track', relevance: row.relevance, item: track });
            continue;
        }
        if (row.type === 'artist' && typeof row.item.name === 'string') {
            results.push({ type: 'artist', relevance: row.relevance, item: { id: row.item.id, name: row.item.name, image_url: row.item.imageUrl || row.item.artworkUrl } });
            continue;
        }
        if (row.type === 'label' && typeof row.item.name === 'string') {
            results.push({ type: 'label', relevance: row.relevance, item: { id: row.item.id, name: row.item.name } });
            continue;
        }
        if (row.type === 'album') {
            results.push({
                type: 'album',
                relevance: row.relevance,
                item: { id: row.item.id, title: row.item.title, artist_name: row.item.artistName, image_url: coverUrlFor(row.item.artworkId) || row.item.imageUrl },
            });
        }
    }

    return results;
}

const ResultKind = memo(({ type }: { type: RankedResultType }) => {
    const Icon = type === 'artist' ? UserRound : type === 'album' ? Disc3 : type === 'label' ? Building2 : Music2;
    return (
        <span className="search-page-result-kind">
            <Icon size={12} aria-hidden="true" />
            {type === 'label' ? 'Record label' : type}
        </span>
    );
});

ResultKind.displayName = 'ResultKind';

const SearchResultRow = memo(({
    result,
    recordingDetail,
    onPlay,
    onContextMenu,
    artistLinkMap,
    knownArtistKeys,
    onPicked,
}: {
    result: RankedResult;
    recordingDetail?: string;
    onPlay: (track: TrackInfo) => void;
    onContextMenu: (track: TrackInfo, x: number, y: number) => void;
    artistLinkMap: ArtistLinks;
    knownArtistKeys: KnownArtistKeys;
    /** A result was chosen: it joins "Your last searches". */
    onPicked: (entry: RecentSearchEntry | null) => void;
}) => {
    const routerNavigate = useNavigate();
    // Open what was chosen, and remember it.
    const open = (entry: RecentSearchEntry, to: To, options?: NavigateOptions) => {
        onPicked(entry);
        void routerNavigate(to, options);
    };
    // Only track results have a menu; the hook runs for every row (hook order).
    const menuTrigger = useContextMenuTrigger((x, y) => {
        if (result.type === 'track') onContextMenu(result.item, x, y);
    });

    if (result.type === 'artist') {
        const artist = result.item;
        return (
            <button
                type="button"
                onClick={() => open({ type: 'artist', id: artist.id, name: artist.name, imageUrl: artist.image_url || undefined }, `/library/artist/${encodeURIComponent(artist.id)}`, { state: { backLabel: 'Back to Search' } })}
                onPointerEnter={prefetchArtistDetail}
                onPointerDown={prefetchArtistDetail}
                onFocus={prefetchArtistDetail}
                className="search-page-result-row"
            >
                <span className="search-page-result-art search-page-result-art--artist">
                    <ArtistInitial name={artist.name} className="text-lg" />
                </span>
                <span className="search-page-result-copy">
                    <span className="search-page-result-title">{artist.name}</span>
                    <span className="search-page-result-meta">Artist in your library</span>
                </span>
                <ResultKind type="artist" />
            </button>
        );
    }

    if (result.type === 'label') {
        const label = result.item;
        return (
            <button
                type="button"
                onClick={() => open({ type: 'label', id: label.id, name: label.name }, labelPath(label.id), { state: { backLabel: 'Back to Search' } })}
                className="search-page-result-row"
            >
                <span className="search-page-result-art search-page-result-art--label" aria-hidden="true">
                    <Building2 size={22} />
                </span>
                <span className="search-page-result-copy">
                    <span className="search-page-result-title">{label.name}</span>
                    <span className="search-page-result-meta">Record label in your library</span>
                </span>
                <ResultKind type="label" />
            </button>
        );
    }

    if (result.type === 'album') {
        const album = result.item;
        const title = album.title || 'Unknown Album';
        const artist = album.artist_name || 'Unknown Artist';
        const artistLink = resolveArtistLink(artist, artistLinkMap);
        const albumEntry: RecentSearchEntry = { type: 'album', id: album.id, title, artist, artUrl: album.image_url || undefined };
        return (
            <div className="search-page-result-row">
                <button
                    type="button"
                    aria-label={`Open album ${title}`}
                    onClick={() => open(albumEntry, `/library/album/${encodeURIComponent(album.id)}`, { state: { backLabel: 'Back to Search' } })}
                    onPointerEnter={prefetchAlbumDetail}
                    onPointerDown={prefetchAlbumDetail}
                    onFocus={prefetchAlbumDetail}
                    className="search-page-album-art-button"
                >
                    <AlbumArt
                        artUrl={album.image_url || undefined}
                        artist={artist}
                        album={title}
                        size={56}
                        className="search-page-result-art"
                    />
                </button>
                <span className="search-page-result-copy">
                    <button
                        type="button"
                        onClick={() => open(albumEntry, `/library/album/${encodeURIComponent(album.id)}`, { state: { backLabel: 'Back to Search' } })}
                        onPointerEnter={prefetchAlbumDetail}
                        onPointerDown={prefetchAlbumDetail}
                        onFocus={prefetchAlbumDetail}
                        className="search-page-result-title search-page-track-title"
                    >
                        {title}
                    </button>
                    <span className="search-page-result-meta">
                        {artistLink ? (
                            <Link
                                onClick={() => onPicked(artistEntryFromLink(artistLink, artist))}
                                to={artistLink}
                                state={{ backLabel: 'Back to Search' }}
                                onPointerEnter={prefetchArtistDetail}
                                onPointerDown={prefetchArtistDetail}
                                onFocus={prefetchArtistDetail}
                                className="search-result-artist-link"
                            >
                                {artist}
                            </Link>
                        ) : artist}
                    </span>
                </span>
                <ResultKind type="album" />
            </div>
        );
    }

    const track = result.item;
    const title = track.title || track.path.split(/[\\/]/).pop() || 'Unknown Track';
    const artistNames = getTrackArtistDisplayNames(track, knownArtistKeys);
    const canOpenAlbum = Boolean(track.albumId);

    return (
        <div {...menuTrigger} className="search-page-result-row search-page-result-row--track group">
            <button
                type="button"
                aria-label={`Play ${title}`}
                onClick={() => onPlay(track)}
                className="search-page-track-play"
            >
                <AlbumArt
                    artUrl={track.artUrl}
                    artist={track.artist}
                    album={track.album}
                    size={56}
                    className="search-page-result-art"
                />
                <span className="search-page-track-play-overlay" aria-hidden="true">
                    <Play size={18} fill="currentColor" />
                </span>
            </button>
            <div className="search-page-result-copy search-page-track-link">
                <button
                    type="button"
                    disabled={!canOpenAlbum}
                    onClick={() => {
                        if (!track.albumId) return;
                        open({ type: 'track', id: track.id, track }, `/library/album/${encodeURIComponent(track.albumId)}?track=${encodeURIComponent(track.id)}`, {
                            state: { backLabel: 'Back to Search' },
                        });
                    }}
                    onPointerEnter={canOpenAlbum ? prefetchAlbumDetail : undefined}
                    onPointerDown={canOpenAlbum ? prefetchAlbumDetail : undefined}
                    onFocus={canOpenAlbum ? prefetchAlbumDetail : undefined}
                    className="search-page-result-title search-page-track-title"
                    aria-label={canOpenAlbum ? `Open ${track.album || 'album'} and highlight ${title}` : undefined}
                >
                    {title}
                </button>
                <span className="search-page-result-meta">
                    {artistNames.length > 0 ? artistNames.map((artistName, artistIndex) => {
                        const artistLink = resolveTrackArtistLink(artistName, artistIndex, track, artistLinkMap);
                        return (
                            <React.Fragment key={`${artistName}-${artistIndex}`}>
                                {artistIndex > 0 && ' · '}
                                {artistLink ? (
                                    <Link
                                        onClick={() => onPicked(artistEntryFromLink(artistLink, artistName))}
                                        to={artistLink}
                                        state={{ backLabel: 'Back to Search' }}
                                        onPointerEnter={prefetchArtistDetail}
                                        onPointerDown={prefetchArtistDetail}
                                        onFocus={prefetchArtistDetail}
                                        className="search-result-artist-link"
                                    >
                                        {artistName}
                                    </Link>
                                ) : artistName}
                            </React.Fragment>
                        );
                    }) : 'Unknown Artist'}
                    {recordingDetail && ` · ${recordingDetail}`}
                </span>
            </div>
            <ResultKind type="track" />
            <button
                type="button"
                aria-label={`More options for ${title}`}
                onClick={event => onContextMenu(track, event.clientX, event.clientY)}
                className="search-page-row-action search-result-context-action"
            >
                <MoreHorizontal size={18} />
            </button>
        </div>
    );
});

SearchResultRow.displayName = 'SearchResultRow';

const SearchPageSkeleton = () => (
    <div className="search-page-results" aria-hidden="true">
        {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className="search-page-result-row search-page-result-skeleton">
                <span className="search-page-result-art" />
                <span className="search-page-result-copy">
                    <span className="search-page-skeleton-line search-page-skeleton-line--title" />
                    <span className="search-page-skeleton-line search-page-skeleton-line--meta" />
                </span>
            </div>
        ))}
    </div>
);

export const SearchResultsPage: React.FC = () => {
    const [searchParams] = useSearchParams();
    const query = (searchParams.get('q') || '').trim();
    const getAuthHeader = usePlayerStore(state => state.getAuthHeader);
    const setPlaylist = usePlayerStore(state => state.setPlaylist);
    const openContextMenu = usePlayerStore(state => state.openContextMenu);
    const artists = usePlayerStore(state => state.artists);
    const knownArtistKeys = useKnownArtistKeys();
    const [results, setResults] = useState<RankedResult[]>([]);
    const [nextCursor, setNextCursor] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const requestRef = useRef<AbortController | null>(null);
    const loadingRef = useRef(false);
    const sentinelRef = useRef<HTMLDivElement>(null);
    const artistLinkMap = React.useMemo(() => artistLinks(artists), [artists]);

    const loadPage = useCallback(async (cursor: string | null, replace: boolean) => {
        if (!query || loadingRef.current) return;

        requestRef.current?.abort();
        const controller = new AbortController();
        requestRef.current = controller;
        loadingRef.current = true;
        setLoading(true);
        setError(null);

        const params = new URLSearchParams({
            q: query,
            limit: String(SEARCH_PAGE_SIZE),
            types: SEARCH_RESULT_TYPES,
        });
        if (cursor) params.set('cursor', cursor);

        try {
            let data: RankedApiResponse;
            try {
                data = await norsonaApiRequest<RankedApiResponse>(`/search/ranked?${params.toString()}`, getAuthHeader(), { signal: controller.signal });
            } catch (requestError) {
                if (controller.signal.aborted) throw requestError;
                throw new Error(requestError instanceof NorsonaApiError && requestError.status === 400
                    ? 'This search link is no longer valid.'
                    : 'Search could not be loaded.');
            }
            const incoming = hydrateRankedResults(Array.isArray(data?.results) ? data.results : []);

            setResults(previous => {
                if (replace) return incoming;
                const seen = new Set(previous.map(getResultKey));
                return [...previous, ...incoming.filter(result => !seen.has(getResultKey(result)))];
            });
            setNextCursor(typeof data.nextCursor === 'string' ? data.nextCursor : null);
        } catch (requestError) {
            if (controller.signal.aborted) return;
            setError(requestError instanceof Error ? requestError.message : 'Search could not be loaded.');
        } finally {
            if (requestRef.current === controller) {
                requestRef.current = null;
                loadingRef.current = false;
                setLoading(false);
            }
        }
    }, [getAuthHeader, query]);

    useEffect(() => {
        requestRef.current?.abort();
        loadingRef.current = false;
        setResults([]);
        setNextCursor(null);
        setError(null);
        if (query) void loadPage(null, true);

        return () => requestRef.current?.abort();
    }, [loadPage, query]);

    useEffect(() => {
        const sentinel = sentinelRef.current;
        if (!sentinel || !nextCursor || loading || error) return;

        const observer = new IntersectionObserver(entries => {
            if (entries[0]?.isIntersecting) void loadPage(nextCursor, false);
        }, { rootMargin: '480px 0px' });
        observer.observe(sentinel);
        return () => observer.disconnect();
    }, [error, loadPage, loading, nextCursor]);

    const userId = usePlayerStore(state => state.currentUser?.id);
    const handlePicked = useCallback((entry: RecentSearchEntry | null) => {
        if (entry) rememberSearch(userId, entry, getAuthHeader());
    }, [getAuthHeader, userId]);
    const handlePlay = useCallback((track: TrackInfo) => {
        handlePicked({ type: 'track', id: track.id, track });
        setPlaylist([track], 0);
    }, [handlePicked, setPlaylist]);

    const handleContextMenu = useCallback((track: TrackInfo, x: number, y: number) => {
        openContextMenu(track, x, y);
    }, [openContextMenu]);

    const details = React.useMemo(() => searchRecordingDetails(results.flatMap(result =>
        result.type === 'track' ? [result.item] : [])), [results]);
    const initialLoading = loading && results.length === 0;
    const noResults = !loading && !error && query.length > 0 && results.length === 0;

    return (
        <main className="page-container search-page">
            <header className="search-page-header">
                <span className="search-page-header-icon" aria-hidden="true"><Search size={20} /></span>
                <div className="min-w-0">
                    <p className="search-page-eyebrow">Library search</p>
                    <h1 className="search-page-title">
                        {query ? <>Results for <span>&ldquo;{query}&rdquo;</span></> : 'Search your library'}
                    </h1>
                    {results.length > 0 ? (
                        <p className="search-page-count">{results.length} result{results.length === 1 ? '' : 's'} loaded</p>
                    ) : null}
                </div>
            </header>

            {!query ? (
                <div className="search-page-empty">
                    <Search size={36} strokeWidth={1.4} aria-hidden="true" />
                    <h2>Enter a search above</h2>
                    <p>Find artists, albums, and tracks from your library.</p>
                </div>
            ) : initialLoading ? (
                <SearchPageSkeleton />
            ) : noResults ? (
                <div className="search-page-empty" role="status">
                    <Search size={36} strokeWidth={1.4} aria-hidden="true" />
                    <h2>No results found</h2>
                    <p>Try a different artist, album, or track name.</p>
                </div>
            ) : (
                <div className="search-page-results" aria-live="polite">
                    {results.map(result => (
                        <SearchResultRow
                            key={getResultKey(result)}
                            result={result}
                            recordingDetail={result.type === 'track' ? details.get(result.item.id) : undefined}
                            onPlay={handlePlay}
                            onContextMenu={handleContextMenu}
                            artistLinkMap={artistLinkMap}
                            knownArtistKeys={knownArtistKeys}
                            onPicked={handlePicked}
                        />
                    ))}

                    {error ? (
                        <div className="search-page-load-state" role="alert">
                            <p>{error}</p>
                            <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => void loadPage(results.length > 0 ? nextCursor : null, results.length === 0)}
                            >
                                <RefreshCw size={15} />
                                Retry
                            </button>
                        </div>
                    ) : null}

                    {loading && results.length > 0 ? (
                        <div className="search-page-load-state" role="status">Loading more results…</div>
                    ) : null}

                    <div ref={sentinelRef} className="search-page-sentinel" aria-hidden="true" />
                    {!nextCursor && results.length > 0 && !error ? (
                        <p className="search-page-end">Showing all confident matches</p>
                    ) : null}
                </div>
            )}
        </main>
    );
};

export default SearchResultsPage;
