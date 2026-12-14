import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2, Shuffle } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import { auroraApiRequest, type Track } from '../../api/auroraApi';
import {
  fetchBrowseAlbums,
  fetchBrowseArtists,
  fetchBrowseLabels,
  fetchBrowseMix,
  stylePath,
  type BrowseFilter,
} from '../../api/browse';
import { labelPath } from '../../api/labels';
import { toPlayableTracks } from '../../utils/playableTracks';
import { AlbumCard, AlbumCardSkeleton } from '../library/AlbumCard';
import { AlbumArt } from '../AlbumArt';
import { ArtistInitial } from '../library/ArtistInitial';
import { AuroraCard } from './AuroraCard';
import type { BrowseAlbum, BrowseArtist, BrowseLabel, BrowseCountry, BrowseDecade, BrowseDescriptorCount, BrowseStyleRef } from '../../../shared/api/v1';
import { descriptorLabel } from '../../../shared/descriptors';
import { countryName } from '../../../shared/places';

/**
 * Starts playback from Browse. Shuffle plays a mix the server picks: a
 * handful of a genre's or style's strongest tracks (15 to 30, or all of a
 * small one), spread over artists; Infinity mode, when on, carries on from
 * there. An album plays in order. `busy` names the control that is loading,
 * so only its button shows a spinner.
 */
export function useBrowsePlayer() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async (key: string, load: () => Promise<Track[]>, source?: { kind: 'album'; id: string }) => {
    const { setPlaylist, addToast } = usePlayerStore.getState();
    setBusy(key);
    try {
      const tracks = toPlayableTracks(await load());
      if (tracks.length === 0) { addToast('No tracks to play here yet.', 'info'); return; }
      await setPlaylist(tracks, 0, source ?? null);
    } catch {
      addToast('Could not load these tracks. Try again.', 'error');
    } finally {
      setBusy(current => (current === key ? null : current));
    }
  }, []);

  const playFilter = useCallback((key: string, filter: BrowseFilter) => run(key, () =>
    fetchBrowseMix(usePlayerStore.getState().getAuthHeader(), filter)), [run]);

  const playAlbum = useCallback((albumId: string) => run(`album:${albumId}`, async () =>
    (await auroraApiRequest<{ tracks: Track[] }>(`/albums/${encodeURIComponent(albumId)}`, usePlayerStore.getState().getAuthHeader())).tracks,
  { kind: 'album', id: albumId }), [run]);

  return { busy, playFilter, playAlbum };
}

/** One row of narrowing toggles: one pick at a time, again to clear. */
const FilterRow: React.FC<{
  label: string; name: string; options: Array<{ value: string; label: string; trackCount: number }>;
  picked: string | null; onPick: (value: string | null) => void;
}> = ({ label, name, options, picked, onPick }) => (
  <div className="browse-filter" role="group" aria-label={`Narrow Shuffle ${name} by ${label.toLowerCase()}`}>
    <span className="browse-decades__label">{label}</span>
    <span className="browse-filter__options">
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          className={`btn btn-tab btn-sm${picked === o.value ? ' active' : ''}`}
          aria-pressed={picked === o.value}
          onClick={() => onPick(picked === o.value ? null : o.value)}
          title={`${o.trackCount.toLocaleString()} ${o.trackCount === 1 ? 'track' : 'tracks'}`}
        >
          {o.label}
        </button>
      ))}
    </span>
  </div>
);

export interface ShuffleNarrowing { decade?: number; country?: string; vocals?: string; mood?: string }

/**
 * Shuffle, narrowed by decade, country, vocals and mood: each row is a set of
 * toggles, and the one Shuffle plays what's picked ("Hip Hop · Denmark ·
 * 1990s"). Decades go by the original release year; vocals and moods by the
 * artists' tags. A row with fewer than two choices is hidden, except vocals
 * and moods, where one choice still narrows.
 */
export const ShuffleFilters: React.FC<{
  name: string;
  decades: BrowseDecade[];
  countries: BrowseCountry[];
  vocals?: BrowseDescriptorCount[];
  moods?: BrowseDescriptorCount[];
  busy: boolean;
  onShuffle: (narrow: ShuffleNarrowing) => void;
}> = ({ name, decades, countries, vocals = [], moods = [], busy, onShuffle }) => {
  const [picked, setPicked] = useState<{ decade: string | null; country: string | null; vocals: string | null; mood: string | null }>(
    { decade: null, country: null, vocals: null, mood: null });
  const pick = (key: keyof typeof picked) => (value: string | null) => setPicked(current => ({ ...current, [key]: value }));
  const rows = [
    { key: 'decade' as const, label: 'Decade', min: 2, options: decades.filter(d => d.trackCount > 0).map(d => ({ value: String(d.decade), label: `${d.decade}s`, trackCount: d.trackCount })) },
    { key: 'country' as const, label: 'Country', min: 2, options: countries.map(c => ({ value: c.country, label: countryName(c.country), trackCount: c.trackCount })) },
    { key: 'vocals' as const, label: 'Vocals', min: 1, options: vocals.map(v => ({ value: v.value, label: v.value === 'female' ? 'Female' : v.value === 'male' ? 'Male' : v.value, trackCount: v.trackCount })) },
    { key: 'mood' as const, label: 'Mood', min: 1, options: moods.map(m => ({ value: m.value, label: descriptorLabel('mood', m.value), trackCount: m.trackCount })) },
  ].filter(r => r.options.length >= r.min);
  const parts = [
    picked.mood ? descriptorLabel('mood', picked.mood) : null,
    picked.country ? countryName(picked.country) : null,
    picked.vocals ? descriptorLabel('vocals', picked.vocals) : null,
    picked.decade ? `${picked.decade}s` : null,
  ].filter(Boolean);
  const label = `Shuffle ${[name, ...parts].join(' · ')}`;
  return (
    <>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => onShuffle({
          decade: picked.decade ? Number(picked.decade) : undefined,
          country: picked.country ?? undefined,
          vocals: picked.vocals ?? undefined,
          mood: picked.mood ?? undefined,
        })}
        disabled={busy}
        aria-label={label}
      >
        {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Shuffle size={16} aria-hidden="true" />}
        Shuffle{parts.length > 0 && <span className="browse-shuffle__narrow">· {parts.join(' · ')}</span>}
      </button>
      {rows.length > 0 && (
        <div className="browse-filters">
          {rows.map(r => <FilterRow key={r.key} label={r.label} name={name} options={r.options} picked={picked[r.key]} onPick={pick(r.key)} />)}
        </div>
      )}
    </>
  );
};

/** A stored cover (by its art hash), with the media token the art route needs. */
export const coverUrlFor = (artworkId: string | null | undefined): string | undefined => {
  if (!artworkId) return undefined;
  const token = usePlayerStore.getState().mediaAccessToken || '';
  return `/api/art?hash=${encodeURIComponent(artworkId)}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
};

const albumArtUrl = (album: BrowseAlbum['album']) => coverUrlFor(album.artworkId) || album.imageUrl || undefined;

/** "12 of 29 tracks" when only part of the album is in the genre or style. */
const albumSubtitle = (item: BrowseAlbum) => {
  const { album, trackCount } = item;
  const part = trackCount < album.trackCount ? ` · ${trackCount} of ${album.trackCount} tracks` : '';
  return `${album.artistName}${part}`;
};

/** A section that shows its first page and loads more on request. */
function usePagedSection<T>(initial: T[], load: (count: number) => Promise<T[]>, pageSize = 24) {
  const [items, setItems] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(initial.length < pageSize);
  useEffect(() => { setItems(initial); setComplete(initial.length < pageSize); }, [initial, pageSize]);
  const more = async () => {
    setLoading(true);
    try {
      const next = await load(items.length + pageSize);
      setItems(next);
      setComplete(next.length < items.length + pageSize);
    } catch {
      usePlayerStore.getState().addToast('Could not load more. Try again.', 'error');
    } finally {
      setLoading(false);
    }
  };
  return { items, loading, complete, more };
}

const MoreButton: React.FC<{ loading: boolean; onClick: () => void; label: string }> = ({ loading, onClick, label }) => (
  <button type="button" className="btn btn-ghost btn-sm browse-more" onClick={onClick} disabled={loading}>
    {loading && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
    {label}
  </button>
);

export const BrowseAlbumGrid: React.FC<{
  filter: BrowseFilter; initial: BrowseAlbum[]; title: string; backLabel: string;
  onPlay: (albumId: string) => void;
}> = ({ filter, initial, title, backLabel, onPlay }) => {
  const load = useCallback(async (count: number) =>
    (await fetchBrowseAlbums(usePlayerStore.getState().getAuthHeader(), filter, null, count)).data, [filter]);
  const { items, loading, complete, more } = usePagedSection(initial, load);
  if (items.length === 0) return null;
  return (
    <section className="browse-section" aria-label={title}>
      <h2 className="browse-section__title">{title}</h2>
      <div className="album-grid">
        {items.map(item => (
          <AlbumCard
            key={item.album.id}
            title={item.album.title}
            artist={item.album.artistName}
            artUrl={albumArtUrl(item.album)}
            subtitle={albumSubtitle(item)}
            editionLabel={item.album.editionLabel}
            linkTo={`/library/album/${item.album.id}`}
            albumId={item.album.id}
            linkState={{ backLabel }}
            onPlay={() => onPlay(item.album.id)}
          />
        ))}
      </div>
      {!complete && <MoreButton loading={loading} onClick={more} label="Show more albums" />}
    </section>
  );
};

export const BrowseArtistGrid: React.FC<{ filter: BrowseFilter; initial: BrowseArtist[]; title: string; backLabel: string; name: string }> = ({
  filter, initial, title, backLabel, name,
}) => {
  const load = useCallback(async (count: number) =>
    (await fetchBrowseArtists(usePlayerStore.getState().getAuthHeader(), filter, null, count)).data, [filter]);
  const { items, loading, complete, more } = usePagedSection(initial, load);
  if (items.length === 0) return null;
  return (
    <section className="browse-section" aria-label={title}>
      <h2 className="browse-section__title">{title}</h2>
      <div className="artist-grid">
        {items.map(({ artist, share, albumCount }) => (
          <Link key={artist.id} to={`/library/artist/${artist.id}`} state={{ backLabel }} className="browse-artist no-underline">
            <span className="browse-artist__image" aria-hidden="true">
              {artist.imageUrl
                ? <img src={artist.imageUrl} alt="" loading="lazy" decoding="async" />
                : <ArtistInitial name={artist.name} className="text-3xl md:text-4xl text-[var(--color-primary)] opacity-60" />}
            </span>
            <span className="browse-artist__name">{artist.name}</span>
            <span className="browse-artist__meta">
              {share >= 0.995 ? `${albumCount} ${albumCount === 1 ? 'album' : 'albums'}` : `${Math.round(share * 100)} % ${name}`}
            </span>
          </Link>
        ))}
      </div>
      {!complete && <MoreButton loading={loading} onClick={more} label="Show more artists" />}
    </section>
  );
};

/**
 * Record labels with releases in the genre or style, most first: the first
 * 12 come with the page, "Show all" loads the rest. Each opens the label
 * narrowed to this genre or style, with the cover of its newest release here.
 */
export const BrowseLabelGrid: React.FC<{ filter: BrowseFilter; initial: BrowseLabel[]; total: number; backLabel: string }> = ({
  filter, initial, total, backLabel,
}) => {
  const [items, setItems] = useState(initial);
  const [loading, setLoading] = useState(false);
  useEffect(() => { setItems(initial); }, [initial]);
  const showAll = async () => {
    setLoading(true);
    try {
      const auth = usePlayerStore.getState().getAuthHeader();
      const all: BrowseLabel[] = [];
      let cursor: string | null = null;
      do {
        const page = await fetchBrowseLabels(auth, filter, cursor, 200);
        all.push(...page.data);
        cursor = page.page.nextCursor;
      } while (cursor && all.length < 2000);
      setItems(all);
    } catch {
      usePlayerStore.getState().addToast('Could not load more. Try again.', 'error');
    } finally {
      setLoading(false);
    }
  };
  if (items.length === 0) return null;
  const narrowed = filter.style !== undefined ? { style: filter.style } : filter.genre ? { genre: filter.genre } : null;
  return (
    <section className="browse-section" aria-label="Labels">
      <h2 className="browse-section__title">Labels</h2>
      <div className="artist-grid">
        {items.map(({ label, releaseCount, artworkId }) => (
          <Link key={label.id} to={labelPath(label.id, narrowed)} state={{ backLabel }} className="browse-artist no-underline">
            <span className="browse-artist__image browse-artist__image--cover" aria-hidden="true">
              <AlbumArt artUrl={coverUrlFor(artworkId)} album={label.name} size={256} className="w-full h-full object-cover" />
            </span>
            <span className="browse-artist__name">{label.name}</span>
            <span className="browse-artist__meta">{releaseCount} {releaseCount === 1 ? 'release' : 'releases'}</span>
          </Link>
        ))}
      </div>
      {items.length < total && <MoreButton loading={loading} onClick={() => void showAll()} label={`Show all ${total} labels`} />}
    </section>
  );
};

export const BrowseGridSkeleton: React.FC<{ count?: number }> = ({ count = 12 }) => (
  <div className="album-grid" aria-hidden="true">
    {Array.from({ length: count }).map((_, i) => <AlbumCardSkeleton key={i} />)}
  </div>
);

/** Loading failed: say so and offer Retry. */
export const BrowseError: React.FC<{ message: string; onRetry: () => void }> = ({ message, onRetry }) => (
  <div className="browse-error" role="alert">
    <p>{message}</p>
    <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>Retry</button>
  </div>
);

/**
 * "Sounds close to": nearby styles as Browse cards. The line under each name
 * is its genre, since the nearest styles often sit in another one; Play
 * shuffles the style. Compact: one row of smaller cards, for a page where
 * the styles support something else (a track's rays).
 */
export const NearStyleCards: React.FC<{
  styles: BrowseStyleRef[]; backLabel: string; busy: string | null;
  onPlay: (style: BrowseStyleRef) => void; compact?: boolean;
}> = ({ styles, backLabel, busy, onPlay, compact = false }) => (
  <div className={compact ? 'browse-card-grid browse-card-grid--compact' : 'browse-card-grid'}>
    {styles.map(style => (
      <AuroraCard
        key={style.id}
        name={style.name}
        meta={style.genre}
        to={stylePath(style.id)}
        backLabel={backLabel}
        onPlay={() => onPlay(style)}
        busy={busy === `style:${style.id}`}
      />
    ))}
  </div>
);

/** A small album cover, as everywhere else: rounded and clipped. */
export const CoverThumb: React.FC<{ artworkId: string | null; title: string; artist?: string }> = ({ artworkId, title, artist }) => (
  <span className="rays-cover" aria-hidden="true">
    <AlbumArt artUrl={coverUrlFor(artworkId)} album={title} artist={artist} size={96} className="w-full h-full object-cover" />
  </span>
);
