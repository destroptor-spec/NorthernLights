import React, { useState, useEffect, useRef, useCallback, useLayoutEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { usePlayerStore } from '../store';
import { Search as SearchIcon, X, Play, MoreHorizontal, ChevronDown, Building2, History } from 'lucide-react';
import { clearRecentSearches, forgetSearch, refreshRecentSearches, rememberSearch, useRecentSearches } from '../utils/recentSearches';
import { TrackInfo } from '../utils/fileSystem';
import { auroraApiRequest, type AlbumSummary, type ArtistSummary, type Track } from '../api/auroraApi';
import { toPlayableTracks } from '../utils/playableTracks';
import { searchRecordingDetails } from '../utils/searchRecordingDetails';
import { AlbumArt } from './AlbumArt';
import { ArtistInitial } from './library/ArtistInitial';
import { LoveButton } from './LoveButton';
import { useKnownArtistKeys } from '../hooks/useKnownArtistKeys';
import { ContextMenuTarget } from './ContextMenuTarget';
import { labelPath } from '../api/labels';
import { SEARCH_RESULT_TYPES } from '../../shared/librarySearch';
import { buildArtistLinkMap, getTrackArtistDisplayNames, resolveArtistLink, resolveTrackArtistLink } from '../utils/artistLinks';

// ─── helpers ─────────────────────────────────────────────────────────────────

function useIsMobile(breakpoint = 640) {
    const [isMobile, setIsMobile] = useState(() => window.innerWidth < breakpoint);
    useEffect(() => {
        const mq = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);
        const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
        mq.addEventListener('change', handler);
        return () => mq.removeEventListener('change', handler);
    }, [breakpoint]);
    return isMobile;
}

// ─── shared result-list subcomponent ─────────────────────────────────────────

interface ResultsProps {
    query: string;
    matchedArtists: { name: string; id: string }[];
    matchedAlbums: { title: string; artist: string; id: string; artUrl?: string }[];
    matchedTracks: TrackInfo[];
    matchedLabels: { name: string; id: string }[];
    onArtistClick: (id: string) => void;
    onAlbumClick: (id: string) => void;
    onTrackPlay: (track: TrackInfo) => void;
    onTrackOpen: (track: TrackInfo) => void;
    artistLinkMap: ReadonlyMap<string, string>;
    knownArtistKeys: Set<string>;
    onNavigate: () => void;
    openContextMenu: (track: TrackInfo, x: number, y: number) => void;
}

interface SearchMatches {
    matchedArtists: { name: string; id: string }[];
    matchedAlbums: { title: string; artist: string; id: string; artUrl?: string }[];
    matchedTracks: TrackInfo[];
    matchedLabels: { name: string; id: string }[];
}

const SearchResults = React.memo(function SearchResults({
    query,
    matchedArtists,
    matchedAlbums,
    matchedTracks,
    matchedLabels,
    onArtistClick,
    onAlbumClick,
    onTrackPlay,
    onTrackOpen,
    artistLinkMap,
    knownArtistKeys,
    onNavigate,
    openContextMenu,
}: ResultsProps) {
    const details = useMemo(() => searchRecordingDetails(matchedTracks), [matchedTracks]);
    const noResults =
        matchedArtists.length === 0 && matchedAlbums.length === 0 && matchedTracks.length === 0 && matchedLabels.length === 0;

    return (
        <div className="global-search-results-list flex flex-col gap-6">
            {noResults && (
                <div role="status" className="text-center text-[var(--color-text-muted)] py-12 text-sm">
                    No results found for &ldquo;{query}&rdquo;
                </div>
            )}

            {matchedArtists.length > 0 && (
                <div className="space-y-2">
                    <h4 className="text-xs font-bold tracking-wider uppercase text-[var(--color-text-muted)] mx-2">
                        Artists
                    </h4>
                    <div className="grid grid-cols-1 gap-1">
                        {matchedArtists.map(artist => (
                            <button
                                key={artist.id}
                                type="button"
                                onClick={() => onArtistClick(artist.id)}
                                className="global-search-result-row flex items-center gap-3 w-full text-left p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                            >
                                <div className="w-10 h-10 rounded-full bg-primary/20 flex items-center justify-center flex-shrink-0 text-[var(--color-primary)] font-bold">
                                    <ArtistInitial name={artist.name} className="text-base" />
                                </div>
                                <span className="font-medium text-[var(--color-text-primary)] truncate">
                                    {artist.name}
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {matchedAlbums.length > 0 && (
                <div className="space-y-2">
                    <h4 className="text-xs font-bold tracking-wider uppercase text-[var(--color-text-muted)] mx-2">
                        Albums
                    </h4>
                    <div className="grid grid-cols-1 gap-1">
                        {matchedAlbums.map(album => {
                            const artistLink = resolveArtistLink(album.artist, artistLinkMap);
                            return (
                                <div
                                    key={album.id}
                                    className="global-search-result-row flex items-center gap-3 w-full text-left p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                                >
                                    <button
                                        type="button"
                                        aria-label={`Open album ${album.title}`}
                                        onClick={() => onAlbumClick(album.id)}
                                        className="w-10 h-10 flex-shrink-0 rounded-md overflow-hidden"
                                    >
                                        {album.artUrl ? (
                                            <img
                                                src={album.artUrl}
                                                className="w-full h-full object-cover shadow-sm"
                                                alt=""
                                            />
                                        ) : (
                                            <span className="w-full h-full bg-[var(--color-surface)] border border-[var(--color-border)] flex items-center justify-center">
                                                <span className="text-[var(--color-text-muted)] text-[8px] uppercase">
                                                    No Art
                                                </span>
                                            </span>
                                        )}
                                    </button>
                                    <div className="flex flex-col overflow-hidden text-left flex-1 min-w-0">
                                        <button
                                            type="button"
                                            onClick={() => onAlbumClick(album.id)}
                                            className="font-medium text-[var(--color-text-primary)] truncate text-left"
                                        >
                                            {album.title}
                                        </button>
                                        <span className="text-xs text-[var(--color-text-secondary)] truncate">
                                            {artistLink ? (
                                                <Link
                                                    to={artistLink}
                                                    state={{ backLabel: 'Back to Search' }}
                                                    onClick={onNavigate}
                                                    className="search-result-artist-link"
                                                >
                                                    {album.artist}
                                                </Link>
                                            ) : album.artist}
                                        </span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {matchedLabels.length > 0 && (
                <div className="space-y-2">
                    <h4 className="text-xs font-bold tracking-wider uppercase text-[var(--color-text-muted)] mx-2">
                        Record labels
                    </h4>
                    <div className="grid grid-cols-1 gap-1">
                        {matchedLabels.map(label => (
                            <Link
                                key={label.id}
                                to={labelPath(label.id)}
                                state={{ backLabel: 'Back to Search' }}
                                onClick={onNavigate}
                                className="global-search-result-row flex items-center gap-3 w-full text-left p-2 rounded-xl no-underline hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                            >
                                <span className="w-10 h-10 rounded-md bg-primary/20 flex items-center justify-center flex-shrink-0 text-[var(--color-primary)]" aria-hidden="true">
                                    <Building2 size={18} />
                                </span>
                                <span className="flex flex-col min-w-0">
                                    <span className="font-medium text-[var(--color-text-primary)] truncate">{label.name}</span>
                                    <span className="text-xs text-[var(--color-text-secondary)]">Record label</span>
                                </span>
                            </Link>
                        ))}
                    </div>
                </div>
            )}

            {matchedTracks.length > 0 && (
                <div className="space-y-2">
                    <h4 className="text-xs font-bold tracking-wider uppercase text-[var(--color-text-muted)] mx-2">
                        Tracks
                    </h4>
                    <div className="grid grid-cols-1 gap-1">
                        {matchedTracks.map((track, i) => {
                            const artistNames = getTrackArtistDisplayNames(track, knownArtistKeys);
                            return (
                                <ContextMenuTarget
                                    key={track.id || i}
                                    onOpenMenu={(x, y) => openContextMenu(track, x, y)}
                                    className="global-search-result-row group flex items-center gap-3 w-full text-left p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
                                >
                                <button
                                    type="button"
                                    aria-label={`Play ${track.title || 'track'}`}
                                    className="relative w-10 h-10 flex-shrink-0 cursor-pointer"
                                    onClick={() => onTrackPlay(track)}
                                >
                                    <AlbumArt
                                        artUrl={track.artUrl}
                                        artist={track.artist}
                                        size={40}
                                        className="w-full h-full rounded-md object-cover shadow-sm"
                                    />
                                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 rounded-md transition-opacity flex items-center justify-center">
                                        <Play size={16} className="text-white ml-0.5" />
                                    </div>
                                </button>
                                <div className="global-search-track-link flex flex-col flex-1 overflow-hidden min-w-0 text-left">
                                    <button
                                        type="button"
                                        onClick={() => onTrackOpen(track)}
                                        disabled={!track.albumId}
                                        aria-label={track.albumId ? `Open ${track.album || 'album'} and highlight ${track.title || 'track'}` : undefined}
                                        className="font-medium text-[var(--color-text-primary)] truncate text-left"
                                    >
                                        {track.title || track.path.split(/[\\\/]/).pop()}
                                    </button>
                                    <span className="text-xs text-[var(--color-text-secondary)] truncate">
                                        {artistNames.length > 0 ? artistNames.map((artistName, artistIndex) => {
                                            const artistLink = resolveTrackArtistLink(artistName, artistIndex, track, artistLinkMap);
                                            return (
                                                <React.Fragment key={`${artistName}-${artistIndex}`}>
                                                    {artistIndex > 0 && ' · '}
                                                    {artistLink ? (
                                                        <Link
                                                            to={artistLink}
                                                            state={{ backLabel: 'Back to Search' }}
                                                            onClick={onNavigate}
                                                            className="search-result-artist-link"
                                                        >
                                                            {artistName}
                                                        </Link>
                                                    ) : artistName}
                                                </React.Fragment>
                                            );
                                        }) : 'Unknown Artist'}
                                        {details.get(track.id) && ` · ${details.get(track.id)}`}
                                    </span>
                                </div>
                                <button
                                    aria-label="More options"
                                    onClick={e => {
                                        e.stopPropagation();
                                        openContextMenu(track, e.clientX, e.clientY);
                                    }}
                                    className="search-result-context-action opacity-0 group-hover:opacity-100 p-2 text-[var(--color-text-muted)] transition-ui flex-shrink-0"
                                >
                                    <MoreHorizontal size={16} />
                                </button>
                                <LoveButton track={track} size={15} className="p-2 flex-shrink-0" />
                                </ContextMenuTarget>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
});

// ─── main component ───────────────────────────────────────────────────────────


/**
 * Map GET /api/v1/search into the dropdown's shapes. Album cards read
 * `artist`/`artUrl`, which v1 names `artistName`/`imageUrl`.
 */
export function mapQuickSearchResults(data: { artists?: ArtistSummary[]; albums?: AlbumSummary[]; tracks?: Track[]; labels?: Array<{ id: string; name: string }> }) {
    return {
        matchedArtists: (data.artists || []).map((a) => ({ name: a.name, id: a.id })),
        matchedLabels: (data.labels || []).map((l) => ({ name: l.name, id: l.id })),
        matchedAlbums: (data.albums || []).map((a) => ({
            title: a.title || 'Unknown Album',
            artist: a.artistName || 'Unknown Artist',
            id: a.id,
            artUrl: a.imageUrl || undefined,
        })),
        matchedTracks: toPlayableTracks(data.tracks || []),
    };
}

// The parent keys this component by the trimmed input. Changing the term
// unmounts its actions immediately, even during the next request's debounce.
function SearchPreview({ query, onSeeAll, ...actions }: Omit<ResultsProps, keyof SearchMatches> & { onSeeAll: () => void }) {
    const [matches, setMatches] = useState<SearchMatches | null>(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            try {
                const data = await auroraApiRequest<{ artists: ArtistSummary[]; albums: AlbumSummary[]; tracks: Track[]; labels?: Array<{ id: string; name: string }> }>(
                    `/search?q=${encodeURIComponent(query)}&artistLimit=5&albumLimit=5&trackLimit=10&labelLimit=3&types=${SEARCH_RESULT_TYPES}`,
                    usePlayerStore.getState().getAuthHeader(), { signal: controller.signal },
                );
                if (!controller.signal.aborted) setMatches(mapQuickSearchResults(data));
            } catch {
                if (!controller.signal.aborted) setFailed(true);
            }
        }, attempt ? 0 : 150);
        return () => { window.clearTimeout(timer); controller.abort(); };
    }, [query, attempt]);

    return (
        <>
            <Link to={`/search?q=${encodeURIComponent(query)}`} onClick={onSeeAll}
                className="btn btn-ghost btn-sm w-full mb-2"><span className="truncate">See all results for “{query}”</span></Link>
            {failed ? (
                <div className="search-page-load-state" role="alert">
                    <p>Search could not be loaded.</p>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                        setFailed(false);
                        setAttempt(current => current + 1);
                    }}>Retry</button>
                </div>
            ) : matches ? <SearchResults query={query} {...actions} {...matches} />
                : <div className="search-page-load-state" role="status">Searching…</div>}

        </>
    );
}

/** `header`: the header's pill (desktop). `tab`: the phone's bottom-bar tab, which always opens the full-screen search. */
export const GlobalSearch: React.FC<{ variant?: 'header' | 'tab' }> = ({ variant = 'header' }) => {
    const setPlaylist = usePlayerStore(state => state.setPlaylist);
    const openContextMenu = usePlayerStore(state => state.openContextMenu);
    const artists = usePlayerStore(state => state.artists);
    const userId = usePlayerStore(state => state.currentUser?.id);
    const recentSearches = useRecentSearches(userId);
    const knownArtistKeys = useKnownArtistKeys();
    const navigate = useNavigate();
    const location = useLocation();
    const isNarrow = useIsMobile();
    const isTab = variant === 'tab';
    const isMobile = isTab || isNarrow;

    const [isExpanded, setIsExpanded] = useState(false);
    const [isClosing, setIsClosing] = useState(false);
    const [query, setQuery] = useState('');
    const triggerRef = useRef<HTMLButtonElement>(null);
    const restoreFocus = useRef(false);
    const overlayRef = useRef<HTMLDivElement>(null);
    const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});

    const inputRef = useRef<HTMLInputElement>(null);
    const mobileInputRef = useRef<HTMLInputElement>(null);
    const containerRef = useRef<HTMLFormElement>(null);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const closeTimerRef = useRef<number | null>(null);
    // The phone's search grows as a circle out of the button that opened it,
    // and shrinks back into it: the circle's centre and the radius that covers the screen.
    const [origin, setOrigin] = useState<React.CSSProperties>({});

    const handleExpand = () => {
        setQuery(location.pathname === '/search' ? new URLSearchParams(location.search).get('q') || '' : '');
        const rect = triggerRef.current?.getBoundingClientRect();
        if (rect) {
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
            setOrigin({ '--search-x': `${Math.round(x)}px`, '--search-y': `${Math.round(y)}px`, '--search-r': `${Math.ceil(radius)}px` } as React.CSSProperties);
        }
        setIsExpanded(true);
        if (isMobile) void refreshRecentSearches(usePlayerStore.getState().currentUser?.id, usePlayerStore.getState().getAuthHeader());
    };

    useLayoutEffect(() => {
        if (isExpanded) {
            const input = isMobile ? mobileInputRef.current : inputRef.current;
            input?.focus();
            input?.select();
        } else if (restoreFocus.current) {
            restoreFocus.current = false;
            triggerRef.current?.focus();
        }
    }, [isExpanded, isMobile]);

    useLayoutEffect(() => {
        if (!isMobile || !isExpanded) return;
        const previousOverflow = document.body.style.overflow;
        const root = document.getElementById('root');
        const wasInert = root?.inert ?? false;
        if (root) root.inert = true;
        document.body.style.overflow = 'hidden';
        return () => {
            if (root) root.inert = wasInert;
            document.body.style.overflow = previousOverflow;
        };
    }, [isExpanded, isMobile]);

    // The phone's search sits at the bottom, just above the keyboard: follow the
    // visible part of the screen (the keyboard covers fixed elements on phones),
    // at most once a frame, only while the search is open.
    useLayoutEffect(() => {
        const overlay = overlayRef.current;
        const viewport = window.visualViewport;
        if (!isMobile || !isExpanded || !overlay || !viewport) return;
        let frame = 0;
        const apply = () => {
            frame = 0;
            overlay.style.setProperty('--search-vv-top', `${viewport.offsetTop}px`);
            overlay.style.setProperty('--search-vv-height', `${viewport.height}px`);
            overlay.toggleAttribute('data-keyboard', window.innerHeight - viewport.height > 120);
        };
        const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
        apply();
        viewport.addEventListener('resize', schedule);
        viewport.addEventListener('scroll', schedule);
        return () => {
            if (frame) cancelAnimationFrame(frame);
            viewport.removeEventListener('resize', schedule);
            viewport.removeEventListener('scroll', schedule);
        };
    }, [isExpanded, isMobile]);

    // ── close ─────────────────────────────────────────────────────────────────
    const handleClose = useCallback(() => {
        if (closeTimerRef.current) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }

        if (isMobile && isExpanded) {
            setIsClosing(true);
            closeTimerRef.current = window.setTimeout(() => {
                setIsExpanded(false);
                setIsClosing(false);
                setQuery('');
                closeTimerRef.current = null;
            }, 380);
            return;
        }

        setIsExpanded(false);
        setIsClosing(false);
        setQuery('');
    }, [isExpanded, isMobile]);

    useEffect(() => {
        return () => {
            if (closeTimerRef.current) {
                window.clearTimeout(closeTimerRef.current);
            }
        };
    }, []);

    // ── desktop: close on outside click / Escape ──────────────────────────────
    useEffect(() => {
        if (isMobile || !isExpanded) return;

        const handleClickOutside = (e: MouseEvent) => {
            const outside =
                containerRef.current && !containerRef.current.contains(e.target as Node);
            // When the results dropdown isn't mounted (empty, still debouncing,
            // or cleared query) there's nothing to be "inside", so a null ref
            // must count as outside it. Previously `dropdownRef.current && …` made
            // outsideDD falsy in those states, so an outside click never collapsed
            // the field back to its pill (#16).
            const outsideDD =
                !dropdownRef.current || !dropdownRef.current.contains(e.target as Node);
            if (outside && outsideDD) handleClose();
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !usePlayerStore.getState().contextMenu) {
                restoreFocus.current = true;
                handleClose();
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [isMobile, isExpanded, handleClose]);

    const handleOverlayKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (usePlayerStore.getState().contextMenu) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            restoreFocus.current = true;
            handleClose();
        }
        if (event.key !== 'Tab') return;
        const controls = overlayRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, a[href]');
        if (!controls?.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    };

    // ── desktop: portal position ──────────────────────────────────────────────
    useEffect(() => {
        if (!isExpanded || isMobile || !containerRef.current) return;

        const updatePosition = () => {
            if (containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                setDropdownStyle({
                    top: `${rect.bottom + 12}px`,
                    right: `${window.innerWidth - rect.right}px`,
                });
            }
        };

        updatePosition();
        window.addEventListener('resize', updatePosition);
        const scrollParent = containerRef.current.closest('.overflow-x-auto');
        if (scrollParent) scrollParent.addEventListener('scroll', updatePosition);

        return () => {
            window.removeEventListener('resize', updatePosition);
            if (scrollParent) scrollParent.removeEventListener('scroll', updatePosition);
        };
    }, [isExpanded, isMobile]);

    // ── filter logic ──────────────────────────────────────────────────────────
    const rawQuery = query.trim();
    const hasQuery = rawQuery.length > 0;
    const artistLinkMap = useMemo(() => buildArtistLinkMap(artists), [artists]);

    // ── shared handlers ───────────────────────────────────────────────────────
    // Choosing a result makes the search one of "Your last searches".
    const handlePicked = useCallback(() => {
        rememberSearch(userId, rawQuery, usePlayerStore.getState().getAuthHeader());
        handleClose();
    }, [handleClose, rawQuery, userId]);
    const handleArtistClick = useCallback((artistId: string) => {
        navigate(`/library/artist/${artistId}`);
        handlePicked();
    }, [handlePicked, navigate]);
    const handleAlbumClick = useCallback((albumId: string) => {
        navigate(`/library/album/${albumId}`);
        handlePicked();
    }, [handlePicked, navigate]);
    const handleTrackPlay = useCallback((track: TrackInfo) => {
        if (!track) return;
        setPlaylist([track], 0);
        handlePicked();
    }, [handlePicked, setPlaylist]);
    const handleTrackOpen = useCallback((track: TrackInfo) => {
        if (!track.albumId) return;
        navigate(`/library/album/${encodeURIComponent(track.albumId)}?track=${encodeURIComponent(track.id)}`, {
            state: { backLabel: 'Back to Search' },
        });
        handlePicked();
    }, [handlePicked, navigate]);
    const handleSubmit = useCallback((event: React.FormEvent) => {
        event.preventDefault();
        const term = query.trim();
        if (!term) return;
        navigate(`/search?q=${encodeURIComponent(term)}`);
        handleClose();
    }, [handleClose, navigate, query]);

    const preview = hasQuery && !isClosing && (
        <SearchPreview key={rawQuery} query={rawQuery} onArtistClick={handleArtistClick}
            onAlbumClick={handleAlbumClick} onTrackPlay={handleTrackPlay} onTrackOpen={handleTrackOpen}
            artistLinkMap={artistLinkMap} knownArtistKeys={knownArtistKeys} onNavigate={handlePicked}
            onSeeAll={handleClose} openContextMenu={openContextMenu} />
    );
    // The dropdown is portalled past the app shell. Keep Tab order continuous
    // between the expanded field and its first result action.
    const handlePreviewTab = (event: React.KeyboardEvent<HTMLFormElement>) => {
        if (event.key !== 'Tab' || !dropdownRef.current) return;
        const first = dropdownRef.current.querySelector<HTMLElement>('a[href],button:not(:disabled)');
        const clear = containerRef.current?.querySelector<HTMLButtonElement>('.global-search-clear');
        if (event.shiftKey && first && event.target === first) {
            event.preventDefault();
            clear?.focus();
        } else if (!event.shiftKey && clear && event.target === clear && first) {
            event.preventDefault();
            first.focus();
        }
    };
    const icon = <span className="global-search-icon-slot" aria-hidden="true"><SearchIcon size={16} /></span>;
    const pill = (
        <form ref={containerRef} onKeyDown={handlePreviewTab} onSubmit={handleSubmit} className={`global-search-root ${isTab ? 'global-search-root--tab' : isMobile ? 'global-search-root--mobile' : ''}`}>
            {isTab ? (
                <button ref={triggerRef} type="button" aria-label="Search" aria-expanded={isExpanded} aria-haspopup="dialog"
                    className="mobile-tab" data-active={isExpanded || location.pathname === '/search' ? '' : undefined}
                    onClick={handleExpand}>
                    <span className="mobile-tab__pill">
                        <SearchIcon size={22} strokeWidth={isExpanded || location.pathname === '/search' ? 2.2 : 1.8} aria-hidden="true" />
                    </span>
                </button>
            ) : isExpanded && !isMobile ? (
                <div className="global-search-pill global-search-pill--expanded">
                    {icon}
                    <input ref={inputRef} type="search" aria-label="Search library" value={query}
                        onChange={e => setQuery(e.target.value)} placeholder="Search library…"
                        autoComplete="off" className="global-search-input" />
                    {hasQuery && <button type="button" aria-label="Clear search" className="global-search-clear"
                        onClick={() => { setQuery(''); inputRef.current?.focus(); }}><X size={14} /></button>}
                </div>
            ) : (
                <button ref={triggerRef} type="button" aria-label="Search" aria-expanded={isExpanded}
                    aria-haspopup={isMobile ? 'dialog' : undefined}
                    className={`global-search-pill ${isMobile ? 'global-search-pill--mobile' : 'global-search-pill--collapsed'}`}
                    onClick={handleExpand}>
                    {icon}<span className="global-search-label">Search</span>
                </button>
            )}
            {/* Desktop dropdown portal */}
            {isExpanded && !isMobile && hasQuery &&
                createPortal(
                    <div
                        ref={dropdownRef}
                        style={dropdownStyle}
                        className="global-search-dropdown"
                    >
                        {preview}
                    </div>,
                    document.body
                )}
        </form>
    );

    // ── mobile full-screen overlay portal ────────────────────────────────────
    const mobileOverlay = isMobile && isExpanded &&
        createPortal(
            <div role="dialog" aria-modal="true" aria-label="Library search" ref={overlayRef} onKeyDown={handleOverlayKey} style={origin} className={`global-search-mobile-overlay ${isClosing ? 'global-search-mobile-overlay--closing' : ''}`}>
                {/* Results, growing upwards from the field: the first ones nearest the thumb */}
                <div className="global-search-mobile-results">
                    <div className="global-search-mobile-stack">
                        {hasQuery ? preview : recentSearches.length > 0 ? (
                            <section className="global-search-recent" aria-labelledby="global-search-recent-title">
                                <div className="global-search-recent__head">
                                    <h4 id="global-search-recent-title" className="text-xs font-bold tracking-wider uppercase text-[var(--color-text-muted)]">
                                        Your last searches
                                    </h4>
                                    <button type="button" className="global-search-recent__clear" onClick={() => {
                                        clearRecentSearches(userId, usePlayerStore.getState().getAuthHeader());
                                        mobileInputRef.current?.focus();
                                    }}>Clear</button>
                                </div>
                                <ul className="global-search-recent__list">
                                    {recentSearches.map(term => (
                                        <li key={term} className="global-search-recent__row">
                                            <button type="button" className="global-search-result-row global-search-recent__term" onClick={() => {
                                                setQuery(term);
                                                mobileInputRef.current?.focus();
                                            }}>
                                                <History size={18} aria-hidden="true" />
                                                <span className="truncate">{term}</span>
                                            </button>
                                            <button type="button" aria-label={`Remove “${term}” from your last searches`} className="global-search-recent__remove"
                                                onClick={() => forgetSearch(userId, term, usePlayerStore.getState().getAuthHeader())}>
                                                <X size={16} />
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        ) : (
                            <div className="global-search-empty">
                                <SearchIcon size={40} strokeWidth={1.2} />
                                <p className="text-sm">Search artists, albums &amp; tracks</p>
                            </div>
                        )}
                    </div>
                </div>

                {/* The field, at the bottom in the thumb's reach */}
                <div className="global-search-mobile-bar">
                    <button
                        type="button"
                        aria-label="Close search"
                        onClick={() => { restoreFocus.current = true; handleClose(); }}
                        className="flex-shrink-0 p-1 -ml-1 rounded-lg text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] active:scale-95 transition-ui"
                    >
                        <ChevronDown size={24} />
                    </button>

                    {/* Input */}
                    <div className="global-search-mobile-field">
                        <SearchIcon size={16} className="text-[var(--color-text-muted)] flex-shrink-0" />
                        <input
                            ref={mobileInputRef}
                            aria-label="Search library"
                            type="search"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            onKeyDown={e => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleSubmit(e);
                            }}
                            placeholder="Search library…"
                            autoComplete="off"
                            className="flex-1 bg-transparent border-none outline-none text-base text-[var(--color-text-primary)] placeholder-[var(--color-text-muted)]"
                        />
                        {hasQuery && (
                            <button
                                type="button"
                                aria-label="Clear search"
                                onClick={() => { setQuery(''); mobileInputRef.current?.focus(); }}
                                className="global-search-mobile-clear"
                            >
                                <X size={16} />
                            </button>
                        )}
                    </div>
                </div>
            </div>,
            document.body
        );

    return (
        <>
            {pill}
            {mobileOverlay}
        </>
    );
};
