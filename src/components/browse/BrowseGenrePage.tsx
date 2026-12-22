import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Loader2, Shuffle } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import { fetchBrowseGenre, narrowingQuery, stylePath } from '../../api/browse';
import { BackButton } from '../library/BackButton';
import { AuroraCard } from './AuroraCard';
import {
  BrowseAlbumGrid,
  BrowseArtistGrid,
  BrowseLabelGrid,
  BrowseError,
  BrowseGridSkeleton,
  useBrowsePlayer,
} from './browseParts';
import { BrowseFilters, PlaySelectionButton, isNarrowed, useBrowseNarrowing } from './BrowseFilters';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import type { BrowseGenreDetail } from '../../../shared/api/v1';

/** The biggest styles get tiles; every style is listed in the index below. */
/**
 * How many styles show as boxes: two full rows at every width (4 × 2 on a wide desktop, 3 × 2 on a
 * narrower one, 2 × 2 on a tablet, 2 × 3 on a phone); the rest are in the index below.
 */
function useFeaturedStyleCount(): number {
  const wide = useMediaQuery('(min-width: 1280px)');
  const desktop = useMediaQuery('(min-width: 1024px)');
  const tablet = useMediaQuery('(min-width: 768px)');
  return wide ? 8 : desktop ? 6 : tablet ? 4 : 6;
}
/** Index rows before "Show all", so albums and artists stay in reach. */
const INDEX_PREVIEW = 18;

/**
 * One genre: its biggest styles as tiles, an index of every style (and the
 * tracks without a style), then the albums and artists most in it.
 */
export const BrowseGenrePage: React.FC = () => {
  const { genre: rawGenre = '' } = useParams<{ genre: string }>();
  const genre = decodeURIComponent(rawGenre);
  const navigate = useNavigate();
  const [detail, setDetail] = useState<BrowseGenreDetail | null>(null);
  const [error, setError] = useState<{ message: string; missing: boolean } | null>(null);
  const { busy, playFilter, playAlbum } = useBrowsePlayer();
  const [showAllStyles, setShowAllStyles] = useState(false);
  const featuredCount = useFeaturedStyleCount();
  const [narrowing, setNarrowing] = useBrowseNarrowing();
  const narrowed = isNarrowed(narrowing);
  // While a new narrowing loads, the page keeps what it shows, dimmed; a new genre starts over.
  const [refreshing, setRefreshing] = useState(false);
  // What the results show: a new one fades them in again.
  const [shownKey, setShownKey] = useState('');
  const shownGenre = useRef<string | null>(null);
  const request = useRef(0);

  const load = useCallback(() => {
    const id = ++request.current;
    setError(null);
    if (shownGenre.current !== genre) { setDetail(null); shownGenre.current = genre; } else setRefreshing(true);
    fetchBrowseGenre(usePlayerStore.getState().getAuthHeader(), genre, narrowing)
      .then(next => { if (id === request.current) { setDetail(next); setShownKey(`${genre}${narrowingQuery(narrowing)}`); } })
      .catch((e: { status?: number }) => {
        if (id !== request.current) return;
        setDetail(null);
        shownGenre.current = null;
        setError(e?.status === 404
          ? { message: `There is no genre called “${genre}”.`, missing: true }
          : { message: 'Could not load this genre.', missing: false });
      })
      .finally(() => { if (id === request.current) setRefreshing(false); });
  }, [genre, narrowing]);
  useEffect(load, [load]);

  const filter = useMemo(() => ({ genre, ...narrowing }), [genre, narrowing]);
  const query = narrowingQuery(narrowing);
  const backLabel = `Back to ${genre}`;
  const featured = detail?.styles.slice(0, featuredCount) || [];
  const indexed = detail?.styles.slice(featuredCount) || [];
  const indexShown = showAllStyles ? indexed : indexed.slice(0, INDEX_PREVIEW);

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

      {detail && (
        <>
          <header className="browse-hero">
            <h1 className="browse-hero__title">{detail.genre.name}</h1>
            <p className="browse-hero__meta">
              {detail.selectionTrackCount !== undefined
                ? `${detail.selectionTrackCount.toLocaleString()} of ${detail.genre.trackCount.toLocaleString()} tracks`
                : `${detail.genre.trackCount.toLocaleString()} tracks`}
              {detail.styles.length > 0 && `, ${detail.styles.length} ${detail.styles.length === 1 ? 'style' : 'styles'}`}
            </p>
            <div className="browse-hero__actions">
              <PlaySelectionButton
                label={narrowed ? 'Play current selection' : `Play ${detail.genre.name}`}
                busy={busy === 'genre'}
                onClick={() => playFilter('genre', filter)}
              />
            </div>
            <BrowseFilters
              name={detail.genre.name}
              decades={detail.decades}
              countries={detail.countries}
              vocals={detail.vocals}
              moods={detail.moods}
              narrowing={narrowing}
              onChange={setNarrowing}
            />
          </header>

          <div key={shownKey} className="browse-results" data-refreshing={refreshing || undefined} aria-busy={refreshing || undefined}>
          {narrowed && detail.styles.length === 0 && detail.noStyleTrackCount === 0 && detail.albums.length === 0 && detail.artists.length === 0 && (
            <div className="browse-empty browse-empty--narrowed">
              <p>Nothing in {detail.genre.name} matches these filters.</p>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNarrowing({})}>Clear filters</button>
            </div>
          )}

          {featured.length > 0 && (
            <section className="browse-section" aria-label="Biggest styles">
              <h2 className="browse-section__title">Styles</h2>
              <div className="browse-card-grid browse-card-grid--styles">
                {featured.map(style => (
                  <AuroraCard
                    key={style.id}
                    name={style.name}
                    meta={`${style.trackCount.toLocaleString()} ${style.trackCount === 1 ? 'track' : 'tracks'}`}
                    to={`${stylePath(style.id)}${query}`}
                    backLabel={backLabel}
                    onPlay={() => playFilter(`style:${style.id}`, { style: style.id, ...narrowing })}
                    busy={busy === `style:${style.id}`}
                  />
                ))}
              </div>
            </section>
          )}

          {(detail.styles.length > featuredCount || detail.noStyleTrackCount > 0) && (
            <section className="browse-section" aria-label="Every style">
              <h2 className="browse-section__title">{detail.styles.length > featuredCount ? 'Every style' : 'Without a style'}</h2>
              <ul className="browse-index">
                {indexShown.map(style => (
                  <li key={style.id}>
                    <Link to={`${stylePath(style.id)}${query}`} state={{ backLabel }} className="browse-index__row">
                      <span className="browse-index__name">{style.name}</span>
                      <span className="browse-index__count">{style.trackCount.toLocaleString()}</span>
                    </Link>
                  </li>
                ))}
                {detail.noStyleTrackCount > 0 && (
                  <li>
                    <button
                      type="button"
                      className="browse-index__row browse-index__row--plain"
                      onClick={() => playFilter('nostyle', { genre, noStyle: true, ...narrowing })}
                      disabled={busy === 'nostyle'}
                      aria-label={`Shuffle ${detail.genre.name} without a specific style, ${detail.noStyleTrackCount} tracks`}
                    >
                      <span className="browse-index__name">
                        {busy === 'nostyle'
                          ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                          : <Shuffle size={13} aria-hidden="true" />}
                        {detail.genre.name}, no specific style
                      </span>
                      <span className="browse-index__count">{detail.noStyleTrackCount.toLocaleString()}</span>
                    </button>
                  </li>
                )}
              </ul>
              {indexed.length > INDEX_PREVIEW && (
                <button type="button" className="btn btn-ghost btn-sm browse-more" aria-expanded={showAllStyles} onClick={() => setShowAllStyles(v => !v)}>
                  {showAllStyles ? 'Show fewer styles' : `Show all ${indexed.length} styles`}
                </button>
              )}
            </section>
          )}

          <BrowseAlbumGrid filter={filter} initial={detail.albums} title="Albums" backLabel={backLabel} onPlay={playAlbum} />
          <BrowseArtistGrid filter={filter} initial={detail.artists} title="Artists" backLabel={backLabel} name={detail.genre.name} />
          <BrowseLabelGrid filter={filter} initial={detail.labels} total={detail.labelCount} backLabel={backLabel} />
          </div>
        </>
      )}
    </div>
  );
};
