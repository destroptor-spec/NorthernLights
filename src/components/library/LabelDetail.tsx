import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Disc3, Loader2, Play, Shuffle } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import type { LabelAbout, LabelArtist, LabelDetail as LabelInfo, LabelPopularTracks, LabelRelease } from '../../../shared/api/v1';
import {
    fetchLabel, fetchLabelAbout, fetchLabelArtists, fetchLabelPopular, fetchLabelQueue, fetchLabelReleases, labelPath,
} from '../../api/labels';
import type { PageEnvelope } from '../../api/auroraApi';
import { toPlayableTracks } from '../../utils/playableTracks';
import { AlbumCard, AlbumCardSkeleton } from './AlbumCard';
import { ArtistInitial } from './ArtistInitial';
import { BackButton } from './BackButton';
import { FadedHeroImage } from './FadedHeroImage';
import { PopularTracksLoading, PopularTracksSection, type PopularTrackEntry } from './PopularTracksSection';
import { StyleProfileSection } from '../browse/StyleProfileSection';
import { LabelAboutSection, LabelLogo } from './LabelAboutSection';
import { coverUrlFor, useBrowsePlayer } from '../browse/browseParts';

const PAGE = 24;
const SECTION_HEADING = 'font-semibold text-xl tracking-wide text-[var(--color-text-secondary)] mb-4 md:mb-6 border-b border-[var(--glass-border)] pb-2';

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A list the server pages: the first page on mount, more on request. */
function usePagedList<T>(load: (cursor: string | null) => Promise<PageEnvelope<T[]>>) {
    const [items, setItems] = useState<T[]>([]);
    const [next, setNext] = useState<string | null>(null);
    const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
    const [more, setMore] = useState(false);

    useEffect(() => {
        let live = true;
        setItems([]);
        setNext(null);
        setState('loading');
        load(null)
            .then(page => { if (live) { setItems(page.data); setNext(page.page.nextCursor); setState('ready'); } })
            .catch(() => { if (live) setState('failed'); });
        return () => { live = false; };
    }, [load]);

    const loadMore = useCallback(async () => {
        if (!next) return;
        setMore(true);
        try {
            const page = await load(next);
            setItems(current => [...current, ...page.data]);
            setNext(page.page.nextCursor);
        } catch {
            usePlayerStore.getState().addToast('Could not load more. Try again.', 'error');
        } finally {
            setMore(false);
        }
    }, [load, next]);

    return { items, state, hasMore: next !== null, loadingMore: more, loadMore };
}

const MoreButton: React.FC<{ loading: boolean; onClick: () => void; label: string }> = ({ loading, onClick, label }) => (
    <button type="button" className="btn btn-ghost btn-sm browse-more" onClick={onClick} disabled={loading}>
        {loading && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
        {label}
    </button>
);

const releaseSubtitle = ({ album, trackCount }: LabelRelease) => {
    const part = trackCount < album.trackCount ? ` · ${trackCount} of ${album.trackCount} tracks` : '';
    return `${album.artistName}${album.year ? ` · ${album.year}` : ''}${part}`;
};

/** "Popular in your library", as on artist pages: ListenBrainz's counts for the label's songs. */
function useLabelPopular(labelId: string) {
    const available = usePlayerStore(s => s.hasPopularTracks);
    const [result, setResult] = useState<{ id: string; popular: LabelPopularTracks | null } | null>(null);
    useEffect(() => {
        if (available === false) return;
        let live = true;
        fetchLabelPopular(usePlayerStore.getState().getAuthHeader(), labelId)
            .then(popular => { if (live) setResult({ id: labelId, popular }); })
            .catch(() => { if (live) setResult({ id: labelId, popular: null }); });
        return () => { live = false; };
    }, [available, labelId]);
    const current = result?.id === labelId ? result : null;
    return { popular: current?.popular ?? null, loading: available !== false && !current };
}

/**
 * What the providers say (facts, description, logo): asked once the page is
 * up, so the catalogue never waits for it. A label merged into another (the
 * same MusicBrainz id) opens that one instead.
 */
function useLabelAbout(labelId: string) {
    const navigate = useNavigate();
    const [about, setAbout] = useState<{ id: string; about: LabelAbout | null } | null>(null);
    useEffect(() => {
        let live = true;
        fetchLabelAbout(usePlayerStore.getState().getAuthHeader(), labelId)
            .then(result => {
                if (!live) return;
                if (result.movedTo) navigate(labelPath(result.movedTo), { replace: true });
                else setAbout({ id: labelId, about: result });
            })
            .catch(() => { if (live) setAbout({ id: labelId, about: null }); });
        return () => { live = false; };
    }, [labelId, navigate]);
    return about?.id === labelId ? about.about : null;
}

export const LabelDetail: React.FC = () => {
    const { labelId } = useParams<{ labelId: string }>();
    return labelId ? <LabelPage key={labelId} labelId={labelId} /> : null;
};

const LabelPage: React.FC<{ labelId: string }> = ({ labelId }) => {
    const navigate = useNavigate();
    const setPlaylist = usePlayerStore(s => s.setPlaylist);
    const [label, setLabel] = useState<LabelInfo | null>(null);
    const [failure, setFailure] = useState<'missing' | 'failed' | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [busy, setBusy] = useState<'play' | 'shuffle' | null>(null);
    const { playAlbum } = useBrowsePlayer();

    useEffect(() => {
        let live = true;
        setFailure(null);
        fetchLabel(usePlayerStore.getState().getAuthHeader(), labelId)
            .then(detail => { if (live) setLabel(detail); })
            .catch((err: { status?: number }) => { if (live) setFailure(err?.status === 404 ? 'missing' : 'failed'); });
        return () => { live = false; };
    }, [labelId, attempt]);

    const loadReleases = useCallback((cursor: string | null) =>
        fetchLabelReleases(usePlayerStore.getState().getAuthHeader(), labelId, cursor, PAGE), [labelId]);
    const loadArtists = useCallback((cursor: string | null) =>
        fetchLabelArtists(usePlayerStore.getState().getAuthHeader(), labelId, cursor, PAGE), [labelId]);
    const releases = usePagedList<LabelRelease>(loadReleases);
    const artists = usePagedList<LabelArtist>(loadArtists);
    const { popular, loading: popularLoading } = useLabelPopular(labelId);
    const about = useLabelAbout(labelId);

    const name = label?.label.name ?? '';
    const source = useMemo(() => ({ kind: 'label' as const, id: labelId, name: name || undefined }), [labelId, name]);

    const popularEntries = useMemo<PopularTrackEntry[]>(() => {
        const tracks = popular?.tracks ?? [];
        const playable = toPlayableTracks(tracks.map(t => t.track));
        return tracks.map((entry, i) => ({
            track: playable[i],
            rank: i + 1,
            playcount: String(entry.listens),
            listeners: entry.listeners === null ? undefined : String(entry.listeners),
        }));
    }, [popular]);
    const playPopular = useCallback((startIndex: number) => {
        void setPlaylist(popularEntries.map(e => e.track), startIndex, source);
    }, [popularEntries, setPlaylist, source]);

    const play = async (shuffle: boolean) => {
        const { addToast, getAuthHeader } = usePlayerStore.getState();
        setBusy(shuffle ? 'shuffle' : 'play');
        try {
            const tracks = toPlayableTracks(await fetchLabelQueue(getAuthHeader(), labelId, shuffle));
            if (tracks.length === 0) { addToast('No tracks to play here yet.', 'info'); return; }
            await setPlaylist(tracks, 0, source);
        } catch {
            addToast('Could not load these tracks. Try again.', 'error');
        } finally {
            setBusy(null);
        }
    };

    if (failure === 'missing') {
        return (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <Disc3 className="w-12 h-12 text-[var(--color-text-muted)] opacity-30 mb-4" />
                <p className="text-lg font-medium text-[var(--color-text-secondary)]">Label not found</p>
                <p className="text-sm text-[var(--color-text-muted)] mt-1">No track in your library names this label any more.</p>
            </div>
        );
    }
    if (failure === 'failed' && !label) {
        return (
            <div className="page-container">
                <BackButton onClick={() => navigate(-1)} />
                <p>Could not load this label.</p>
                <button className="btn btn-ghost btn-sm mt-3" onClick={() => setAttempt(n => n + 1)}>Retry</button>
            </div>
        );
    }

    const heroArt = coverUrlFor(label?.artworkId);
    const backLabel = name ? `Back to ${name}` : 'Back to label';

    return (
        <div className="label-detail page-container relative">
            {heroArt && <FadedHeroImage src={heroArt} variant="wide" />}
            <div className="relative z-10">
                {about?.logo && <LabelLogo logo={about.logo} className="label-hero-logo" />}
                <BackButton onClick={() => navigate(-1)} />

                <header className="mb-8 md:mb-12">
                    {label ? (
                        <>
                            <h1 className="font-bold text-4xl md:text-6xl lg:text-7xl tracking-tight text-[var(--color-text-primary)]">
                                {name}
                            </h1>
                            <p className="mt-3 text-sm md:text-base text-[var(--color-text-secondary)]">
                                {['Record label', plural(label.releaseCount, 'release'), plural(label.artistCount, 'artist'), plural(label.trackCount, 'track')].join(' · ')}
                            </p>
                        </>
                    ) : (
                        <>
                            <div className="h-12 md:h-16 w-3/4 max-w-xl rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none" />
                            <div className="mt-3 h-5 w-64 rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none" />
                        </>
                    )}
                    <div className="mt-6 flex flex-wrap items-center gap-3">
                        <button
                            type="button"
                            className="btn btn-play !px-6"
                            onClick={() => void play(false)}
                            disabled={!label || busy !== null}
                            aria-label={name ? `Play ${name}` : 'Play'}
                        >
                            {busy === 'play'
                                ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                                : <Play className="h-4 w-4 shrink-0" fill="currentColor" aria-hidden="true" />}
                            Play
                        </button>
                        <button
                            type="button"
                            className="btn btn-ghost btn-lg"
                            onClick={() => void play(true)}
                            disabled={!label || busy !== null}
                            aria-label={name ? `Shuffle ${name}` : 'Shuffle'}
                        >
                            {busy === 'shuffle'
                                ? <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                                : <Shuffle size={16} aria-hidden="true" />}
                            Shuffle
                        </button>
                    </div>
                </header>

                {popularLoading && <PopularTracksLoading />}
                {popularEntries.length > 0 && (
                    <PopularTracksSection entries={popularEntries} countLabel="ListenBrainz" playsWord="listens" onPlay={playPopular} />
                )}

                {(releases.state === 'loading' || releases.items.length > 0) && (
                    <section className="mb-12" aria-label="Releases">
                        <h2 className={SECTION_HEADING}>Releases</h2>
                        <div className="album-grid">
                            {releases.state === 'loading'
                                ? Array.from({ length: 6 }).map((_, i) => <AlbumCardSkeleton key={i} />)
                                : releases.items.map(item => (
                                    <AlbumCard
                                        key={item.album.id}
                                        title={item.album.title}
                                        artist={item.album.artistName}
                                        artUrl={coverUrlFor(item.album.artworkId) || item.album.imageUrl || undefined}
                                        subtitle={releaseSubtitle(item)}
                                        editionLabel={item.album.editionLabel}
                                        linkTo={`/library/album/${item.album.id}`}
                                        albumId={item.album.id}
                                        linkState={{ backLabel }}
                                        onPlay={() => void playAlbum(item.album.id)}
                                    />
                                ))}
                        </div>
                        {releases.hasMore && <MoreButton loading={releases.loadingMore} onClick={releases.loadMore} label="Show more releases" />}
                    </section>
                )}

                {artists.items.length > 0 && (
                    <section className="mb-12" aria-label="Artists on these releases">
                        <h2 className={SECTION_HEADING}>Artists on these releases</h2>
                        <div className="artist-grid">
                            {artists.items.map(({ artist, releaseCount }) => (
                                <Link key={artist.id} to={`/library/artist/${artist.id}`} state={{ backLabel }} className="browse-artist no-underline">
                                    <span className="browse-artist__image" aria-hidden="true">
                                        {artist.imageUrl
                                            ? <img src={artist.imageUrl} alt="" loading="lazy" decoding="async" />
                                            : <ArtistInitial name={artist.name} className="text-3xl md:text-4xl text-[var(--color-primary)] opacity-60" />}
                                    </span>
                                    <span className="browse-artist__name">{artist.name}</span>
                                    <span className="browse-artist__meta">{plural(releaseCount, 'release')}</span>
                                </Link>
                            ))}
                        </div>
                        {artists.hasMore && <MoreButton loading={artists.loadingMore} onClick={artists.loadMore} label="Show more artists" />}
                    </section>
                )}

                {label && <LabelAboutSection name={name} about={about} coverUrl={heroArt} />}

                <StyleProfileSection kind="label" id={labelId} name={name} />
            </div>
        </div>
    );
};
