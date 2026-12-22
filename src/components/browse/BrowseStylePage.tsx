import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { usePlayerStore } from '../../store/index';
import { fetchBrowseStyle, genrePath, narrowingQuery } from '../../api/browse';
import { BackButton } from '../library/BackButton';
import {
  BrowseAlbumGrid,
  BrowseArtistGrid,
  BrowseLabelGrid,
  BrowseError,
  BrowseGridSkeleton,
  NearStyleCards,
  useBrowsePlayer,
} from './browseParts';
import { BrowseFilters, PlaySelectionButton, isNarrowed, useBrowseNarrowing } from './BrowseFilters';
import type { BrowseStyleDetail } from '../../../shared/api/v1';

/**
 * One style: its genre, Shuffle, decades, the albums and artists most in it,
 * and the styles that sound closest (once it has a centroid).
 */
export const BrowseStylePage: React.FC = () => {
  const { styleId: rawId = '' } = useParams<{ styleId: string }>();
  const styleId = Number(rawId);
  const navigate = useNavigate();
  const [detail, setDetail] = useState<BrowseStyleDetail | null>(null);
  const [error, setError] = useState<{ message: string; missing: boolean } | null>(null);
  const { busy, playFilter, playAlbum } = useBrowsePlayer();
  const [narrowing, setNarrowing] = useBrowseNarrowing();
  const narrowed = isNarrowed(narrowing);
  // While a new narrowing loads, the page keeps what it shows, dimmed; a new style starts over.
  const [refreshing, setRefreshing] = useState(false);
  const [shownKey, setShownKey] = useState('');
  const shownStyle = useRef<number | null>(null);
  const request = useRef(0);

  const load = useCallback(() => {
    const id = ++request.current;
    setError(null);
    if (!Number.isInteger(styleId) || styleId <= 0) { setDetail(null); setError({ message: 'There is no such style.', missing: true }); return; }
    if (shownStyle.current !== styleId) { setDetail(null); shownStyle.current = styleId; } else setRefreshing(true);
    fetchBrowseStyle(usePlayerStore.getState().getAuthHeader(), styleId, narrowing)
      .then(next => { if (id === request.current) { setDetail(next); setShownKey(`${styleId}${narrowingQuery(narrowing)}`); } })
      .catch((e: { status?: number }) => {
        if (id !== request.current) return;
        setDetail(null);
        shownStyle.current = null;
        setError(e?.status === 404
          ? { message: 'There is no such style.', missing: true }
          : { message: 'Could not load this style.', missing: false });
      })
      .finally(() => { if (id === request.current) setRefreshing(false); });
  }, [styleId, narrowing]);
  useEffect(load, [load]);

  const filter = useMemo(() => ({ style: styleId, ...narrowing }), [styleId, narrowing]);
  const style = detail?.style;
  const backLabel = style ? `Back to ${style.name}` : 'Back';

  return (
    <div className="genre-detail page-container browse">
      <BackButton onClick={() => navigate(-1)} />

      {error && (error.missing
        ? <p className="browse-empty">{error.message}</p>
        : <BrowseError message={error.message} onRetry={load} />)}

      {!detail && !error && (
        <>
          <div className="h-14 md:h-20 w-2/3 max-w-lg rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none mb-6" />
          <BrowseGridSkeleton count={6} />
        </>
      )}

      {detail && style && (
        <>
          <header className="browse-hero">
            <Link to={genrePath(style.genre)} state={{ backLabel }} className="browse-hero__eyebrow">{style.genre}</Link>
            <h1 className="browse-hero__title">{style.name}</h1>
            <p className="browse-hero__meta">
              {detail.selectionTrackCount !== undefined
                ? `${detail.selectionTrackCount.toLocaleString()} of ${style.trackCount.toLocaleString()} ${style.trackCount === 1 ? 'track' : 'tracks'}`
                : `${style.trackCount.toLocaleString()} ${style.trackCount === 1 ? 'track' : 'tracks'}`}
            </p>
            <div className="browse-hero__actions">
              <PlaySelectionButton
                label={narrowed ? 'Play current selection' : `Play ${style.name}`}
                busy={busy === 'style'}
                onClick={() => playFilter('style', filter)}
              />
            </div>
            <BrowseFilters
              name={style.name}
              decades={detail.decades}
              countries={detail.countries}
              vocals={detail.vocals}
              moods={detail.moods}
              narrowing={narrowing}
              onChange={setNarrowing}
            />
          </header>

          <div key={shownKey} className="browse-results" data-refreshing={refreshing || undefined} aria-busy={refreshing || undefined}>
          <BrowseAlbumGrid filter={filter} initial={detail.albums} title="Albums" backLabel={backLabel} onPlay={playAlbum} />
          <BrowseArtistGrid filter={filter} initial={detail.artists} title="Artists" backLabel={backLabel} name={style.name} />
          <BrowseLabelGrid filter={filter} initial={detail.labels} total={detail.labelCount} backLabel={backLabel} />
          {detail.albums.length === 0 && detail.artists.length === 0 && (narrowed ? (
            <div className="browse-empty browse-empty--narrowed">
              <p>Nothing in {style.name} matches these filters.</p>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNarrowing({})}>Clear filters</button>
            </div>
          ) : (
            <p className="browse-empty">No albums in this style yet.</p>
          ))}
          </div>

          {detail.soundsCloseTo.length > 0 && (
            <section className="browse-section" aria-label="Sounds close to">
              <h2 className="browse-section__title">Sounds close to</h2>
              <p className="browse-section__lede">Styles whose tagged tracks sound most like {style.name}'s, from any genre.</p>
              <NearStyleCards
                styles={detail.soundsCloseTo}
                backLabel={backLabel}
                busy={busy}
                onPlay={near => playFilter(`style:${near.id}`, { style: near.id })}
              />
            </section>
          )}
        </>
      )}
    </div>
  );
};
