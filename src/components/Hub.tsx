import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { usePlayerStore } from '../store';
import { Play, Pin, PinOff, Disc3, Wand2, Radio, Repeat, Rewind, Sunrise, Sun, Moon, Sunset, User2, ListMusic, Loader2 } from 'lucide-react';
import type { TrackInfo } from '../utils/fileSystem';
import { norsonaApiRequest, type Track } from '../api/norsonaApi';
import { toPlayableTracks } from '../utils/playableTracks';
import type { Playlist, LastOpenedAlbum } from '../store';
import { useDominantColor } from '../hooks/useDominantColor';
import { buildMeshCoverGradient } from '../utils/coverGradient';
import { AuroraCover, wrappedCoverLabel, systemGenreCoverLabel, systemDecadeCoverLabel, systemDecadeGenreCoverLabel } from './library/AuroraCover';
import { LiveConcertsHubSection } from './LiveConcertsHubSection';
import { HorizontalScrollRail } from './HorizontalScrollRail';
import { NowPlayingBadge } from './now-playing/NowPlayingBadge';
import { NowPlayingBars } from './now-playing/NowPlayingBars';
import { useResumeContext, useNowPlayingState } from '../hooks/useNowPlaying';
import { prefetchAlbumDetail, prefetchArtistDetail, prefetchPlaylistDetail } from '../utils/routePrefetch';
import { playlistCovers, playlistTrackCount } from '../utils/playlistTracks';
import type { AlbumHeroState, ArtistHeroState, PlaylistHeroState } from '../utils/heroState';
import { useArtistImageLookup } from '../utils/artistImageLookups';
import { useArtistBackdrop } from '../hooks/useArtistBackdrop';
import { CrossfadeBackdrop, useInterval } from './hub/CrossfadeBackdrop';
import { readHubSnapshot, saveHubSnapshot } from '../utils/hubSnapshot';
import { addedLabel, buildHubNewSlides, type HubSlide } from '../utils/hubNewSlides';
import { useContextMenuTrigger } from '../hooks/useContextMenuTrigger';
import { AlbumContextMenu, type AlbumMenuTarget } from './library/AlbumContextMenu';
import { TracksContextMenu, type TracksMenuProps } from './library/TracksContextMenu';
import { CoverImg } from './CoverImg';

type OpenMenu = (x: number, y: number) => void;

/**
 * Right-click, the menu key and a long press open a Hub card's menu. Keeps
 * the card's own pointer-down (route prefetch) alongside the long-press one.
 */
function useHubMenuTrigger(onMenu: OpenMenu | undefined, onPointerDown?: () => void) {
  const trigger = useContextMenuTrigger((x, y) => onMenu?.(x, y));
  if (!onMenu) return { onPointerDown };
  return {
    ...trigger,
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      onPointerDown?.();
      trigger.onPointerDown(event);
    },
  };
}

/** The one menu the Hub has open: an album's, or any other set of tracks'. */
type HubMenuTarget =
  | { kind: 'album'; album: AlbumMenuTarget }
  | { kind: 'tracks'; menu: Omit<TracksMenuProps, 'position' | 'onClose'> };
type HubMenu = HubMenuTarget & { x: number; y: number };

function getTimeAwareWordmark(now: Date = new Date()): string {
  const hour = now.getHours();
  const day = now.toLocaleDateString(undefined, { weekday: 'long' }).toLowerCase();
  if (hour < 5) return 'late night';
  if (hour < 11) return `${day} morning`;
  if (hour < 14) return `${day} midday`;
  if (hour < 18) return `${day} afternoon`;
  if (hour < 22) return `${day} evening`;
  return `${day} night`;
}

type HubCollection = Partial<Playlist> & { tracks: TrackInfo[] };

const HUB_REFRESH_POLL_MS = 30_000;
const HUB_REFRESH_POLL_DURATION_MS = 2 * 60_000;
const HUB_SWAP_DURATION_MS = 180;

interface JumpTile {
  type: 'album' | 'playlist' | 'artist';
  id: string;
  title: string;
  subtitle: string;
  imageUrl: string | null;
  /** An album's or playlist's cover; null when it has none. */
  artHash?: string | null;
  lastPlayedAt: number;
}

interface ArtistRadioCandidate {
  artistId: string;
  artistName: string;
  imageUrl: string | null;
  recentPlays: number;
  withArtists: string[];
}

interface SmartBundle {
  jumpBackIn: JumpTile[];
  onRepeat: HubCollection | null;
  repeatRewind: HubCollection | null;
  daylist: HubCollection | null;
  artistRadios: ArtistRadioCandidate[];
  // Newest completed Wrapped snapshots (most recent finished year + season).
  // Surfaced as "uniquely yours" cards; older ones live in the Playlists
  // "Wrapped" rail. Frozen server-side once the period ends.
  wrappedYear: HubCollection | null;
  wrappedSeason: HubCollection | null;
  // Generated server-side; not rendered on the Hub today. The Time capsules
  // section is queued for redesign — see TASKS.md "Hub Distill Follow-Up".
  // Kept on the type so the data path is intact when the feature returns.
  seasonalRewind: HubCollection | null;
  yearRewind: HubCollection | null;
}

let hasPlayedHubCardIntro = false;

function getCollectionSignature(collection: HubCollection | null | undefined): string {
  if (!collection) return 'none';
  const trackIds = (collection.tracks || []).map((track) => track.id).join(',');
  return [
    collection.id || '',
    collection.title || '',
    collection.description || '',
    collection.createdAt || '',
    trackIds,
  ].join('|');
}

function getCollectionsSignature(collections: HubCollection[]): string {
  return collections.map(getCollectionSignature).join('||');
}

function getSmartBundleSignature(bundle: SmartBundle | null): string {
  if (!bundle) return 'none';
  const jumpBackIn = bundle.jumpBackIn
    .map((tile) => `${tile.type}:${tile.id}:${tile.title}:${tile.subtitle}:${tile.imageUrl || ''}:${tile.artHash || ''}:${tile.lastPlayedAt}`)
    .join(',');
  const radios = bundle.artistRadios
    .map((radio) => `${radio.artistId}:${radio.artistName}:${radio.imageUrl || ''}:${radio.withArtists.join('+')}`)
    .join(',');
  return [
    jumpBackIn,
    getCollectionSignature(bundle.daylist),
    getCollectionSignature(bundle.onRepeat),
    getCollectionSignature(bundle.repeatRewind),
    getCollectionSignature(bundle.seasonalRewind),
    getCollectionSignature(bundle.yearRewind),
    getCollectionSignature(bundle.wrappedYear),
    getCollectionSignature(bundle.wrappedSeason),
    radios,
  ].join('||');
}

const isCollectionListEmpty = (value: HubCollection[]) => value.length === 0;
const isSmartBundleEmpty = (value: SmartBundle | null) => !value;
type TileSwapPhase = 'idle' | 'out' | 'in';

function useCrossfadedValue<T>(
  value: T,
  signature: string,
  isEmpty: (value: T) => boolean
): { value: T; className: string } {
  const [displayValue, setDisplayValue] = useState(value);
  const [phase, setPhase] = useState<'idle' | 'out' | 'in'>('idle');
  const signatureRef = useRef(signature);
  const displayValueRef = useRef(value);
  const timeoutRef = useRef<number | null>(null);
  const setNextDisplayValue = (nextValue: T) => {
    displayValueRef.current = nextValue;
    setDisplayValue(nextValue);
  };

  useEffect(() => {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }

    if (signatureRef.current === signature) {
      setNextDisplayValue(value);
      setPhase('idle');
      return;
    }

    if (isEmpty(displayValueRef.current)) {
      signatureRef.current = signature;
      setNextDisplayValue(value);
      setPhase('idle');
      return;
    }

    setPhase('out');
    timeoutRef.current = window.setTimeout(() => {
      signatureRef.current = signature;
      setNextDisplayValue(value);
      setPhase('in');
      timeoutRef.current = window.setTimeout(() => {
        setPhase('idle');
        timeoutRef.current = null;
      }, HUB_SWAP_DURATION_MS);
    }, HUB_SWAP_DURATION_MS);

    return () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };
  }, [isEmpty, signature, value]);

  return {
    value: displayValue,
    className: phase === 'out' ? 'hub-swap-out' : phase === 'in' ? 'hub-swap-in' : '',
  };
}

function getTileMotionClassName(phase: TileSwapPhase): string {
  if (phase === 'out') return 'hub-tile-flip-out';
  if (phase === 'in') return 'hub-tile-flip-in';
  return '';
}

function getTileTextMotionClassName(phase: TileSwapPhase): string {
  if (phase === 'out') return 'hub-tile-text-out';
  if (phase === 'in') return 'hub-tile-text-in';
  return '';
}

interface AnimatedTileSlotProps<T> {
  value: T;
  signature: string;
  children: (value: T, phase: TileSwapPhase) => React.ReactNode;
}

function AnimatedTileSlot<T>({ value, signature, children }: AnimatedTileSlotProps<T>) {
  const [displayValue, setDisplayValue] = useState(value);
  const [phase, setPhase] = useState<TileSwapPhase>('idle');
  const signatureRef = useRef(signature);
  const timeoutRef = useRef<number | null>(null);

  useEffect(() => {
    if (signatureRef.current === signature) {
      setDisplayValue(value);
      return;
    }

    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }

    setPhase('out');
    timeoutRef.current = window.setTimeout(() => {
      signatureRef.current = signature;
      setDisplayValue(value);
      setPhase('in');
      timeoutRef.current = window.setTimeout(() => {
        setPhase('idle');
        timeoutRef.current = null;
      }, HUB_SWAP_DURATION_MS);
    }, HUB_SWAP_DURATION_MS);

    return () => {
      if (timeoutRef.current !== null) {
        window.clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };
  }, [signature, value]);

  return <>{children(displayValue, phase)}</>;
}

const HubCardSkeleton: React.FC = () => (
  <div className="p-4 sm:p-5 bg-[var(--color-surface)] rounded-[var(--radius)] animate-pulse motion-reduce:animate-none">
    <div className="flex items-center gap-2 mb-3">
      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg bg-[var(--color-surface-variant)]" />
      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg bg-[var(--color-surface-variant)] -ml-2" />
      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg bg-[var(--color-surface-variant)] -ml-2" />
    </div>
    <div className="h-5 w-3/4 rounded bg-[var(--color-surface-variant)] mb-2" />
    <div className="h-4 w-1/2 rounded bg-[var(--color-surface-variant)]" />
  </div>
);

const JumpBackInSectionSkeleton: React.FC = () => (
  <section aria-hidden="true">
    <div className="h-7 w-32 rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none mb-4" />
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
      {Array.from({ length: 8 }).map((_, i) => (
        <div
          key={i}
          className="h-[64px] rounded-[var(--radius)] bg-[var(--color-surface)] overflow-hidden animate-pulse motion-reduce:animate-none sm:h-[80px]"
        >
          <div className="h-full w-[56px] bg-[var(--color-surface-variant)] sm:w-[80px]" />
        </div>
      ))}
    </div>
  </section>
);

const UniqueYoursSectionSkeleton: React.FC = () => (
  <section aria-hidden="true">
    <div className="h-7 w-40 rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none mb-5" />
    <div className="flex overflow-x-auto snap-x snap-mandatory gap-3 hub-scroll-mobile hub-scroll-unique pb-1 sm:gap-5 sm:pb-2 hide-scrollbar">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="w-[min(52vw,200px)] shrink-0 snap-start sm:w-[190px]">
          <div className="aspect-square rounded-[var(--radius)] bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none" />
          <div className="h-4 w-4/5 rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none mt-3" />
          <div className="h-3 w-2/3 rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none mt-2" />
        </div>
      ))}
    </div>
  </section>
);

const DiscoverSectionSkeleton: React.FC = () => (
  <section aria-hidden="true">
    <div className="h-7 w-32 rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none mb-5" />
    <div className="flex overflow-x-auto snap-x snap-mandatory gap-3 hub-scroll-mobile hub-scroll-unique pb-1 sm:gap-5 sm:pb-2 hide-scrollbar">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="w-[min(52vw,200px)] shrink-0 snap-start sm:w-[190px]">
          <div className="aspect-square rounded-[var(--radius)] bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none" />
          <div className="h-4 w-3/4 rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none mt-3" />
        </div>
      ))}
    </div>
  </section>
);

const ForYouSectionSkeleton: React.FC = () => (
  <section aria-hidden="true">
    <div className="h-7 w-28 rounded bg-[var(--color-surface-variant)] animate-pulse motion-reduce:animate-none mb-5" />
    <div className="flex sm:grid sm:grid-cols-2 lg:grid-cols-3 overflow-x-auto snap-x snap-mandatory gap-4 sm:gap-5 lg:gap-6 hub-scroll-mobile hide-scrollbar">
      {[1, 2, 3].map((i) => (
        <HubCardSkeleton key={i} />
      ))}
    </div>
  </section>
);

interface HubCardProps {
  collection: HubCollection;
  onOpen: () => void;
  onPlay: () => void;
  onPinToggle?: () => void;
  onMenu?: OpenMenu;
  animate?: boolean;
}

const HubCard: React.FC<HubCardProps> = ({ collection, onOpen, onPlay, onPinToggle, onMenu, animate = false }) => {
  const menuProps = useHubMenuTrigger(onMenu, prefetchPlaylistDetail);
  const { artUrls, bgColor, palette, ready: colorsReady } = useDominantColor(collection.tracks);
  const hasCovers = artUrls.length > 0;
  const gradientSeed = `${collection.id || collection.title || 'hub'}:${collection.tracks.map((track) => track.id).join(',')}`;
  const meshGradient = useMemo(
    () => buildMeshCoverGradient(gradientSeed, palette, bgColor),
    [bgColor, gradientSeed, palette]
  );

  return (
    <div
      className={`relative overflow-hidden p-4 sm:p-5 cursor-pointer group rounded-[var(--radius)] bg-[var(--color-surface)] transition-ui duration-200 hover:-translate-y-0.5 hover:shadow-md active:scale-[0.98] ${animate ? 'hub-card-animate' : ''}`}
      onClick={onOpen}
      onPointerEnter={prefetchPlaylistDetail}
      {...menuProps}
      onFocus={prefetchPlaylistDetail}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      aria-label={`play ${collection.title || 'untitled playlist'}`}
    >
      {/* Artwork-derived mesh on a single decorative layer above the glass. */}
      <div
        className={`absolute inset-0 rounded-[inherit] transition-opacity duration-300 pointer-events-none ${colorsReady ? 'opacity-[0.55] group-hover:opacity-75' : 'opacity-0'}`}
        style={{ background: meshGradient }}
      />

      <div className="relative flex items-center mb-3">
        <div className="flex items-center">
          {hasCovers ? (
            artUrls.slice(0, 4).map((url, i) => (
              <div
                key={i}
                className="w-12 h-12 sm:w-14 sm:h-14 shrink-0 overflow-hidden rounded-lg shadow-sm bg-[var(--color-surface-variant)] transition-transform duration-200 group-hover:translate-x-1"
                style={{
                  marginLeft: i > 0 ? '-8px' : 0,
                  zIndex: 10 - i,
                }}
              >
                <CoverImg src={url} alt="" className="h-full w-full object-cover" />
              </div>
            ))
          ) : (
            <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-lg bg-[var(--color-surface-variant)] flex items-center justify-center">
              <Disc3 className="w-6 h-6 text-[var(--color-text-muted)] opacity-40" />
            </div>
          )}
        </div>
      </div>

      <div className="relative z-10">
        <div className="flex items-start justify-between gap-2">
          <h3 className="font-semibold text-base sm:text-lg text-[var(--color-text-primary)] line-clamp-1 group-hover:text-[var(--color-primary)] transition-colors">
            {collection.title || 'untitled playlist'}
          </h3>
          {onPinToggle && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onPinToggle();
              }}
              className="min-w-11 min-h-11 flex items-center justify-center rounded-lg p-2 -m-2 hover:bg-white/10 dark:hover:bg-white/5 transition-colors"
              aria-label={collection.pinned ? 'unpin playlist' : 'pin playlist'}
            >
              {collection.pinned ? (
                <Pin className="w-4 h-4 text-[var(--color-primary)]" />
              ) : (
                <PinOff className="w-4 h-4 text-[var(--color-text-muted)] opacity-0 group-hover:opacity-100 transition-opacity" />
              )}
            </button>
          )}
        </div>

        {collection.description && (
          <p className="text-sm text-[var(--color-text-secondary)] line-clamp-2 mt-1">
            {collection.description}
          </p>
        )}

        <p className="text-xs font-medium text-[var(--color-text-secondary)] mt-2">
          {collection.tracks.length} {collection.tracks.length === 1 ? 'track' : 'tracks'}
        </p>
      </div>

      <button
        onClick={(e) => {
          e.stopPropagation();
          onPlay();
        }}
        className="btn-fab absolute bottom-4 right-4 w-11 h-11 opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 group-focus-within:opacity-100 group-focus-within:translate-y-0 z-20"
        aria-label="play"
      >
        <Play className="w-5 h-5 ml-0.5" fill="currentColor" />
      </button>
    </div>
  );
};

// ─── Jump Back In: compact mixed tile ─────────────────────────────────
interface JumpTileCardProps {
  tile: JumpTile;
  onActivate: (tile: JumpTile) => void;
  onPlay: (tile: JumpTile) => void;
  motionClassName?: string;
  textMotionClassName?: string;
  onMenu?: OpenMenu;
}

/** A tile's own small copy of a cover: it comes sooner than the full picture. */
const thumbnail = (url: string) => (url.startsWith('/api/art?') && !/[?&]size=/.test(url) ? `${url}&size=256` : url);

// Distinct fallback identity per tile type when no artwork is available.
function getJumpTileFallback(type: JumpTile['type']): { gradient: string; Icon: React.FC<any> } {
  if (type === 'artist') {
    return { gradient: 'var(--gradient-jump-tile-artist)', Icon: User2 };
  }
  if (type === 'playlist') {
    return { gradient: 'var(--gradient-jump-tile-playlist)', Icon: ListMusic };
  }
  return { gradient: 'var(--gradient-jump-tile-album)', Icon: Disc3 };
}

const prefetchForTileType = (type: JumpTile['type']) => {
  if (type === 'playlist') prefetchPlaylistDetail();
  else if (type === 'artist') prefetchArtistDetail();
  else if (type === 'album') prefetchAlbumDetail();
};

const JumpTileCard: React.FC<JumpTileCardProps> = ({
  tile,
  onActivate,
  onPlay,
  motionClassName = '',
  textMotionClassName = '',
  onMenu,
}) => {
  const fallback = getJumpTileFallback(tile.type);
  const FallbackIcon = fallback.Icon;
  const handlePrefetch = useCallback(() => prefetchForTileType(tile.type), [tile.type]);
  const menuProps = useHubMenuTrigger(onMenu, handlePrefetch);
  // An artist without a picture asks for one in the background (as ArtistInitial does).
  const lookedUpImage = useArtistImageLookup(tile.type === 'artist' && !tile.imageUrl ? tile.title : null);
  const imageUrl = tile.imageUrl || lookedUpImage;
  return (
    <div
      onClick={() => onActivate(tile)}
      onPointerEnter={handlePrefetch}
      {...menuProps}
      onFocus={handlePrefetch}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate(tile);
        }
      }}
      className={`group relative flex h-[64px] cursor-pointer items-center gap-2 overflow-hidden rounded-[var(--radius)] bg-[var(--color-surface)] text-left transition-colors hover:bg-[var(--color-surface-hover)] sm:h-[80px] sm:gap-3 ${motionClassName}`}
      aria-label={`open ${tile.title}`}
    >
      <div
        className={`relative h-[64px] w-[56px] shrink-0 overflow-hidden sm:h-[80px] sm:w-[80px] ${imageUrl ? 'bg-[var(--color-surface-variant)]' : ''}`}
      >
        {imageUrl ? (
          <CoverImg src={thumbnail(imageUrl)} alt="" className="absolute inset-0 w-full h-full object-cover" />
        ) : (
          <>
            <div className="absolute inset-0" style={{ background: fallback.gradient }} />
            <FallbackIcon
              className="absolute inset-0 m-auto w-7 h-7 text-white/85 drop-shadow"
              strokeWidth={1.5}
            />
          </>
        )}
      </div>
      <div className={`min-w-0 flex-1 py-1 pr-2 sm:pr-3 ${textMotionClassName}`}>
        <span className="line-clamp-2 block text-xs font-semibold leading-tight text-[var(--color-text-primary)] transition-colors group-hover:text-[var(--color-primary)] sm:text-base">
          {tile.title}
        </span>
        {tile.type !== 'playlist' && tile.subtitle && (
          <span className="block text-[11px] text-[var(--color-text-muted)] line-clamp-1 mt-0.5">
            {tile.subtitle}
          </span>
        )}
      </div>
      {/* Play button — hover-only on desktop, hidden entirely on touch.
          All Hub rails stay navigation-first on touch; the Hub header
          resume row owns one-tap play for touch users. */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onPlay(tile);
        }}
        className="btn-fab hidden [@media(hover:hover)]:inline-flex absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 z-10"
        aria-label={`play ${tile.title}`}
      >
        <Play className="w-4 h-4 ml-0.5" fill="currentColor" />
      </button>
    </div>
  );
};

// ─── Unique Card: unified square-cover tile for "Uniquely yours" ──────
// Single shape for daylist / on-repeat / repeat-rewind / artist-radio,
// matching Spotify's row in screenshot 2. The cover treatment varies by
// kind, but the wrapper geometry stays consistent so the row reads as a
// single grid.
type UniqueCardKind =
  | 'daylist'
  | 'on-repeat'
  | 'repeat-rewind'
  | 'artist-radio'
  | 'genre-most-played'
  | 'genre-rediscovery'
  | 'decade'
  | 'decade-genre'
  | 'wrapped';

function getDaylistCover(): { gradient: string; Icon: React.FC<any> } {
  const h = new Date().getHours();
  if (h < 6) return { gradient: 'var(--gradient-daylist-late-night)', Icon: Moon };
  if (h < 11) return { gradient: 'var(--gradient-daylist-morning)', Icon: Sunrise };
  if (h < 16) return { gradient: 'var(--gradient-daylist-midday)', Icon: Sun };
  if (h < 19) return { gradient: 'var(--gradient-daylist-evening)', Icon: Sunset };
  return { gradient: 'var(--gradient-daylist-night)', Icon: Moon };
}

interface UniqueCardProps {
  kind: UniqueCardKind;
  title: string;
  subtitle?: string;
  /**
   * AuroraCover seed — pass the playlist id for families that also render
   * elsewhere (Wrapped: the Playlists rail and the detail hero both seed from
   * the id), so the same playlist gets the same shape on every surface. Falls
   * back to the title for Hub-only families.
   */
  seed?: string;
  imageUrl?: string | null;
  onClick: () => void;
  onPlay?: () => void;
  onMenu?: OpenMenu;
  loading?: boolean;
  coverMotionClassName?: string;
  textMotionClassName?: string;
}

const UniqueCard: React.FC<UniqueCardProps> = ({
  kind,
  title,
  subtitle,
  seed,
  imageUrl,
  onClick,
  onPlay,
  onMenu,
  loading = false,
  coverMotionClassName = '',
  textMotionClassName = '',
}) => {
  const menuProps = useHubMenuTrigger(onMenu, prefetchPlaylistDetail);
  let coverContent: React.ReactNode;
  let badgeLabel: string;

  if (kind === 'daylist') {
    const { gradient, Icon } = getDaylistCover();
    coverContent = (
      <>
        <div className="absolute inset-0" style={{ background: gradient }} />
        <Icon className="absolute right-4 bottom-4 w-12 h-12 text-white/85 drop-shadow" strokeWidth={1.5} />
      </>
    );
    badgeLabel = 'daylist';
  } else if (kind === 'on-repeat') {
    coverContent = (
      <>
        <div className="absolute inset-0" style={{ background: 'var(--gradient-cover-on-repeat)' }} />
        <Repeat className="absolute right-4 bottom-4 w-12 h-12 text-white/85 drop-shadow" strokeWidth={1.5} />
      </>
    );
    badgeLabel = 'on repeat';
  } else if (kind === 'repeat-rewind') {
    coverContent = (
      <>
        <div className="absolute inset-0" style={{ background: 'var(--gradient-cover-rewind)' }} />
        <Rewind className="absolute right-4 bottom-4 w-12 h-12 text-white/85 drop-shadow" strokeWidth={1.5} />
      </>
    );
    badgeLabel = 'rewind';
  } else if (kind === 'artist-radio') {
    coverContent = imageUrl ? (
      <CoverImg src={imageUrl} alt="" className="absolute inset-0 w-full h-full object-cover" />
    ) : (
      <>
        <div className="absolute inset-0" style={{ background: 'var(--gradient-cover-artist-radio)' }} />
        <Radio className="absolute right-4 bottom-4 w-12 h-12 text-white/70 drop-shadow" strokeWidth={1.5} />
      </>
    );
    badgeLabel = 'radio';
  } else if (kind === 'genre-most-played') {
    coverContent = <AuroraCover variant="favourites" seed={title} label={systemGenreCoverLabel(title)} />;
    badgeLabel = 'most played';
  } else if (kind === 'genre-rediscovery') {
    coverContent = <AuroraCover variant="rediscover" seed={title} label={systemGenreCoverLabel(title)} />;
    badgeLabel = 'rediscover';
  } else if (kind === 'decade') {
    coverContent = <AuroraCover variant="decade" seed={title} label={systemDecadeCoverLabel(title)} />;
    badgeLabel = 'decade';
  } else if (kind === 'wrapped') {
    coverContent = (
      <AuroraCover variant="wrapped" seed={seed || title} title={title} label={wrappedCoverLabel(title) || undefined} />
    );
    badgeLabel = 'wrapped';
  } else {
    coverContent = <AuroraCover variant="decade" seed={title} label={systemDecadeCoverLabel(title)} sublabel={systemDecadeGenreCoverLabel(title)} />;
    badgeLabel = 'decade';
  }

  return (
    <div
      onClick={onClick}
      onPointerEnter={prefetchPlaylistDetail}
      {...menuProps}
      onFocus={prefetchPlaylistDetail}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
      aria-disabled={loading}
      className={`group relative flex w-[min(52vw,200px)] shrink-0 snap-start flex-col gap-2.5 cursor-pointer transition-ui duration-200 hover:-translate-y-0.5 sm:w-[190px] sm:gap-3 ${loading ? 'opacity-60 pointer-events-none' : ''}`}
      aria-label={`open ${title}`}
    >
      <div
        className={`relative w-full aspect-square rounded-[var(--radius)] overflow-hidden bg-[var(--color-surface-variant)] shadow-md ring-1 ring-black/10 ${coverMotionClassName}`}
      >
        {coverContent}
        <span className="absolute top-2.5 left-2.5 text-[10px] font-bold uppercase tracking-[0.15em] text-white/95 bg-black/35 backdrop-blur-sm px-2 py-0.5 rounded-full">
          {badgeLabel}
        </span>
        {loading && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/20 backdrop-blur-[1px]">
            <Loader2 className="h-7 w-7 animate-spin text-white drop-shadow" />
          </div>
        )}
        {onPlay && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className="btn-fab absolute bottom-3 left-3 w-10 h-10 opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 group-focus-within:opacity-100 group-focus-within:translate-y-0 z-20"
            aria-label="play"
          >
            <Play className="w-4 h-4 ml-0.5" fill="currentColor" />
          </button>
        )}
      </div>
      <div className={`px-0.5 ${textMotionClassName}`}>
        <p className="font-semibold text-sm text-[var(--color-text-primary)] line-clamp-2 leading-tight group-hover:text-[var(--color-primary)] transition-colors">
          {title}
        </p>
        {subtitle && (
          <p className="mt-1 line-clamp-2 text-xs leading-snug text-[var(--color-text-muted)]">
            {subtitle}
          </p>
        )}
      </div>
    </div>
  );
};

interface HubHeaderProps {
  wordmark: string;
  resumeContext: ReturnType<typeof useResumeContext>;
  playbackState: 'playing' | 'paused' | 'stopped';
  onResume: (index: number) => void;
  onNavigateToSource: (track: TrackInfo) => void;
  lastOpenedAlbum?: LastOpenedAlbum | null;
  onOpenLastAlbum?: () => void;
  /** Shown one at a time when nothing is queued: the newest albums and artists. */
  newSlides: HubSlide[];
  onOpenSlide: (slide: HubSlide) => void;
  onSlideMenu: (slide: HubSlide, x: number, y: number) => void;
  onLastAlbumMenu?: OpenMenu;
  onRefresh?: () => void;
  isRefreshing: boolean;
}

/** How long a slide stays before the next fades in (the fade itself takes 6 s). */
const SLIDE_MS = 14_000;

const HubHeader: React.FC<HubHeaderProps> = ({
  wordmark,
  resumeContext,
  playbackState,
  onResume,
  onNavigateToSource,
  lastOpenedAlbum,
  onOpenLastAlbum,
  newSlides,
  onOpenSlide,
  onSlideMenu,
  onLastAlbumMenu,
  onRefresh,
  isRefreshing,
}) => {
  const isCurrentlyPlaying = playbackState === 'playing' || playbackState === 'paused';
  const showResumeRow = resumeContext !== null;
  // Nothing queued: the newest albums and artists, one after another.
  const showSlides = !showResumeRow && newSlides.length > 0;
  // Nothing queued and nothing new to show → offer the last album the user was browsing.
  const showFallback = !showResumeRow && !showSlides && !!lastOpenedAlbum;
  const headerActive = showResumeRow || showSlides || showFallback;
  // Behind the header: a wide picture of the playing artist, never the cover.
  const artistBackdrop = useArtistBackdrop(showResumeRow ? resumeContext?.track.artistId : null);

  const [slideAt, setSlideAt] = useState(0);
  const [slidesPaused, setSlidesPaused] = useState(false);
  const slide = showSlides ? newSlides[slideAt % newSlides.length] : null;
  const nextSlide = useCallback(() => setSlideAt((at) => at + 1), []);
  useInterval(nextSlide, SLIDE_MS, !showSlides || newSlides.length < 2 || slidesPaused);
  const backdrop = showResumeRow ? artistBackdrop : slide?.backdrop ?? null;

  const handleResumeClick = useCallback(
    (e: React.MouseEvent | React.KeyboardEvent) => {
      e.stopPropagation();
      if (resumeContext) onResume(resumeContext.index);
    },
    [resumeContext, onResume],
  );

  const handleRowClick = useCallback(() => {
    if (resumeContext) onNavigateToSource(resumeContext.track);
  }, [resumeContext, onNavigateToSource]);

  return (
    <header
      className={`hub-header ${headerActive ? 'hub-header--active' : 'hub-header--idle'}`}
      data-backdrop={backdrop ? '' : undefined}
    >
      <CrossfadeBackdrop src={backdrop} className="hub-header-backdrop" />

      <div className="hub-header-content">
        <div className="hub-header-topline">
          <div className="hub-header-copy">
            <h1 className="hub-header-title">
              {wordmark}
            </h1>
          </div>
          {onRefresh && (
            <button
              onClick={onRefresh}
              disabled={isRefreshing}
              className="btn btn-ghost btn-sm hub-header-refresh"
              aria-label="refresh hub"
              title="refresh hub"
            >
              {isRefreshing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Wand2 className="w-4 h-4" />
              )}
              <span className="hidden sm:inline">refresh</span>
            </button>
          )}
        </div>

        {showResumeRow && resumeContext && (
          <HubResumeRow
            track={resumeContext.track}
            remaining={resumeContext.remaining}
            isPlaying={isCurrentlyPlaying}
            playbackState={playbackState}
            onPlay={handleResumeClick}
            onNavigate={handleRowClick}
          />
        )}
        {slide && (
          // No arrows or dots: the slides simply follow each other, and wait
          // while the pointer or the keyboard is on them.
          <div
            className="hub-slides"
            aria-label="new in your library"
            onMouseEnter={() => setSlidesPaused(true)}
            onMouseLeave={() => setSlidesPaused(false)}
            onFocus={() => setSlidesPaused(true)}
            onBlur={() => setSlidesPaused(false)}
          >
            <HubSlideRow key={`${slide.kind}:${slide.id}`} slide={slide} onOpen={() => onOpenSlide(slide)} onMenu={(x, y) => onSlideMenu(slide, x, y)} />
          </div>
        )}
        {showFallback && lastOpenedAlbum && onOpenLastAlbum && (
          <HubLastAlbumRow album={lastOpenedAlbum} onOpen={onOpenLastAlbum} onMenu={onLastAlbumMenu} />
        )}
      </div>
    </header>
  );
};

const HubSlideRow: React.FC<{ slide: HubSlide; onOpen: () => void; onMenu: OpenMenu }> = ({ slide, onOpen, onMenu }) => {
  const [artFailed, setArtFailed] = useState(false);
  const menuProps = useHubMenuTrigger(onMenu);
  const added = addedLabel(slide.addedAt);
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      aria-label={slide.kind === 'album' ? `open ${slide.title}${slide.artist ? ` by ${slide.artist}` : ''}` : `open ${slide.title}`}
      {...menuProps}
      className="hub-resume-row hub-slide group"
    >
      <div className={`hub-resume-art ${slide.kind === 'artist' ? 'hub-resume-art--round' : ''}`}>
        {slide.art && !artFailed ? (
          <CoverImg src={slide.art} alt="" onError={() => setArtFailed(true)} className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            {slide.kind === 'album'
              ? <Disc3 className="w-7 h-7 text-[var(--color-text-muted)] opacity-40" />
              : <User2 className="w-7 h-7 text-[var(--color-text-muted)] opacity-40" />}
          </div>
        )}
      </div>
      <div className="hub-resume-copy">
        <div className="hub-resume-status">
          <span className="hub-resume-label">{slide.kind === 'album' ? 'new album' : 'new artist'}</span>
        </div>
        <div className="hub-resume-title">
          <span>{slide.title}</span>
          {slide.artist && <span className="hub-resume-artist">{slide.artist}</span>}
        </div>
        {added && <div className="hub-resume-meta">{slide.kind === 'album' ? added : `new album ${added}`}</div>}
      </div>
    </div>
  );
};

interface HubLastAlbumRowProps {
  album: LastOpenedAlbum;
  onOpen: () => void;
  onMenu?: OpenMenu;
}

const HubLastAlbumRow: React.FC<HubLastAlbumRowProps> = ({ album, onOpen, onMenu }) => {
  const menuProps = useHubMenuTrigger(onMenu);
  const handleRowKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen();
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={handleRowKey}
      {...menuProps}
      className="hub-resume-row group"
    >
      <div className="hub-resume-art">
        {album.artUrl ? (
          <CoverImg
            src={album.artUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <Disc3 className="w-7 h-7 text-[var(--color-text-muted)] opacity-40" />
          </div>
        )}
      </div>

      <div className="hub-resume-copy">
        <div className="hub-resume-status">
          <span className="hub-resume-label">jump back in</span>
        </div>
        <div className="hub-resume-title">
          <span>{album.title}</span>
          {album.artist && <span className="hub-resume-artist">{album.artist}</span>}
        </div>
        <div className="hub-resume-meta">back to the album you were browsing</div>
      </div>
    </div>
  );
};

interface HubResumeRowProps {
  track: TrackInfo;
  remaining: number;
  isPlaying: boolean;
  playbackState: 'playing' | 'paused' | 'stopped';
  onPlay: (e: React.MouseEvent | React.KeyboardEvent) => void;
  onNavigate: () => void;
}

const HubResumeRow: React.FC<HubResumeRowProps> = ({
  track,
  remaining,
  isPlaying,
  playbackState,
  onPlay,
  onNavigate,
}) => {
  const title = track.title || 'untitled';
  const artist = track.artist || 'unknown artist';
  const album = track.album;
  const remainingLabel =
    remaining === 0 ? 'last track in queue' : `${remaining} track${remaining === 1 ? '' : 's'} left`;

  const handleRowKey = (e: React.KeyboardEvent) => {
    // ARIA button pattern: both Enter and Space activate. Skip when the
    // event came from the nested play button (its own handler runs first
    // and stops propagation in handleResumeClick).
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onNavigate();
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onNavigate}
      onKeyDown={handleRowKey}
      className="hub-resume-row group"
    >
      <div className="hub-resume-art">
        {track.artUrl ? (
          <CoverImg
            src={track.artUrl}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <Disc3 className="w-7 h-7 text-[var(--color-text-muted)] opacity-40" />
          </div>
        )}
        {/* Phones: just the bars, on the cover's bottom-left corner. */}
        {isPlaying && (
          <span className="hub-resume-art-bars">
            <NowPlayingBars state={playbackState === 'playing' ? 'playing' : 'paused'} />
          </span>
        )}
      </div>

      <div className="hub-resume-copy">
        <div className={`hub-resume-status ${isPlaying ? 'hub-resume-status--playing' : ''}`}>
          {isPlaying ? (
            <NowPlayingBadge
              state={playbackState === 'playing' ? 'playing' : 'paused'}
            />
          ) : (
            <span className="hub-resume-label">
              resume
            </span>
          )}
        </div>
        <div className="hub-resume-title">
          <span>{title}</span>
          <span className="hub-resume-artist">{artist}</span>
        </div>
        <div className="hub-resume-meta">
          {album ? `from ${album} · ` : ''}
          {remainingLabel}
        </div>
      </div>

      {!isPlaying && (
        <button
          onClick={onPlay}
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              onPlay(e);
            }
          }}
          className="play-btn-main hub-resume-play"
          aria-label={`resume ${title} by ${artist}`}
          title="resume"
        >
          <Play className="w-5 h-5" fill="currentColor" />
        </button>
      )}
    </div>
  );
};

function getSystemUniqueCardKind(collection: HubCollection): UniqueCardKind {
  const id = collection.id || '';
  if (id.startsWith('engine_genre-most')) return 'genre-most-played';
  if (id.startsWith('engine_genre-stale')) return 'genre-rediscovery';
  if (id.startsWith('engine_decade-genre')) return 'decade-genre';
  if (id.startsWith('engine_decade')) return 'decade';
  return 'genre-most-played';
}

export const Hub: React.FC = () => {
  // Per-field selectors instead of `usePlayerStore()` (whole-store subscription),
  // which re-rendered this 1600-LOC component on every store mutation —
  // including currentIndex/isBuffering/playbackState changes during playback.
  const library = usePlayerStore((s) => s.library);
  const albums = usePlayerStore((s) => s.albums);
  const artists = usePlayerStore((s) => s.artists);
  const albumCount = usePlayerStore((s) => s.albums.length);
  const authToken = usePlayerStore((s) => s.authToken);
  const isLibraryLoading = usePlayerStore((s) => s.isLibraryLoading);
  const mediaAccessToken = usePlayerStore((s) => s.mediaAccessToken);
  // The library is "present" once the entity lists load (entity-first); Hub's
  // own data is server-side, so it shouldn't wait for the full track array.
  const hasLibrary = library.length > 0 || albumCount > 0;
  const setPlaylist = usePlayerStore((s) => s.setPlaylist);
  const getAuthHeader = usePlayerStore((s) => s.getAuthHeader);
  const togglePin = usePlayerStore((s) => s.togglePin);
  const currentUser = usePlayerStore((s) => s.currentUser);
  const fetchPlaylistsFromServer = usePlayerStore((s) => s.fetchPlaylistsFromServer);
  const addToast = usePlayerStore((s) => s.addToast);
  const loadPlaylistTracks = usePlayerStore((s) => s.loadPlaylistTracks);
  const playlists = usePlayerStore((s) => s.playlists);
  const playAtIndex = usePlayerStore((s) => s.playAtIndex);
  const llmConfigured = usePlayerStore((s) => s.aiConfigured);
  const resumeContext = useResumeContext();
  const lastOpenedAlbum = usePlayerStore((s) => s.lastOpenedAlbum);
  // The header's slides when nothing is queued: built only then, from the entity lists.
  const newSlides = useMemo(() => (resumeContext ? [] : buildHubNewSlides(albums, artists, (hash) =>
    `/api/art?hash=${hash}${mediaAccessToken ? `&token=${mediaAccessToken}` : ''}`)), [resumeContext, albums, artists, mediaAccessToken]);
  const playbackStateValue = useNowPlayingState();
  const wordmark = useMemo(() => getTimeAwareWordmark(), []);
  const navigate = useNavigate();
  const [radioLoadingId, setRadioLoadingId] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [openingSmartPlaylistId, setOpeningSmartPlaylistId] = useState<string | null>(null);
  const [generationError, setGenerationError] = useState('');
  const [hubFetchError, setHubFetchError] = useState('');
  const [smartBundleError, setSmartBundleError] = useState('');
  const [shouldAnimateCards] = useState(() => !hasPlayedHubCardIntro);

  // Prefer the fully-hydrated library track when present; otherwise convert
  // the server's v1 track (stream/art URLs with the media token) so Hub works
  // and plays correctly even before the background track list loads.
  const resolveTracks = useCallback((apiTracks: Track[] | undefined): TrackInfo[] =>
    toPlayableTracks(apiTracks || [])
      .map((t) => library.find((lt) => lt.id === t.id) || t), [library]);

  const toSmartBundle = useCallback((data: any): SmartBundle => {
    const resolve = (raw: any) =>
      raw ? { ...raw, tracks: resolveTracks(raw.tracks) } : null;
    const orNull = (col: HubCollection | null) =>
      col && col.tracks.length > 0 ? col : null;
    return {
      jumpBackIn: data.jumpBackIn || [],
      onRepeat: orNull(resolve(data.onRepeat)),
      repeatRewind: orNull(resolve(data.repeatRewind)),
      daylist: orNull(resolve(data.daylist)),
      artistRadios: (data.artistRadios || []).map((c: any) => ({
        artistId: c.artistId,
        artistName: c.artistName,
        imageUrl: c.imageUrl ?? null,
        recentPlays: c.recentPlays ?? 0,
        withArtists: Array.isArray(c.withArtists) ? c.withArtists : [],
      })),
      seasonalRewind: orNull(resolve(data.seasonalRewind)),
      yearRewind: orNull(resolve(data.yearRewind)),
      wrappedYear: orNull(resolve(data.wrappedYear)),
      wrappedSeason: orNull(resolve(data.wrappedSeason)),
    };
  }, [resolveTracks]);

  const toCollections = useCallback((data: any[] | null | undefined): HubCollection[] => (data || [])
    .map((col: any) => ({ ...col, tracks: resolveTracks(col.tracks) }))
    .filter((col: any) => col.tracks.length > 0), [resolveTracks]);

  // Open on the Hub as it was last seen; the server's answer settles in behind.
  const userId = usePlayerStore((state) => state.currentUser?.id);
  const [saved] = useState(() => readHubSnapshot(userId));
  const [collections, setCollections] = useState<HubCollection[]>(() => (saved?.collections ? toCollections(saved.collections as any[]) : []));
  const [smartBundle, setSmartBundle] = useState<SmartBundle | null>(() => (saved?.smart ? toSmartBundle(saved.smart) : null));
  const [isLoading, setIsLoading] = useState(!saved?.collections);
  const [isSmartLoading, setIsSmartLoading] = useState(!saved?.smart);
  const collectionsSignatureRef = useRef(getCollectionsSignature(collections));
  const smartBundleSignatureRef = useRef(smartBundle ? getSmartBundleSignature(smartBundle) : '');

  const fetchSmartBundle = useCallback(async (options: { background?: boolean } = {}) => {
    try {
      const data = await norsonaApiRequest<any>('/hub/smart', getAuthHeader());
      const nextBundle = toSmartBundle(data);
      saveHubSnapshot(userId, { smart: data });
      const nextSignature = getSmartBundleSignature(nextBundle);
      const didChange = smartBundleSignatureRef.current !== nextSignature;
      smartBundleSignatureRef.current = nextSignature;
      setSmartBundle((prev) => (getSmartBundleSignature(prev) === nextSignature ? prev : nextBundle));
      if (didChange) void fetchPlaylistsFromServer();
      setSmartBundleError('');
    } catch (e) {
      console.error('Failed to load smart hub', e);
      if (!options.background) setSmartBundleError('could not load your smart hub. check your connection and try again.');
    } finally {
      if (!options.background) setIsSmartLoading(false);
    }
  }, [fetchPlaylistsFromServer, getAuthHeader, toSmartBundle, userId]);

  const buildPlaylistHero = (collection: HubCollection | Playlist | null | undefined, backLabel = 'Back to Hub'): PlaylistHeroState | undefined => {
    if (!collection) return undefined;
    return {
      kind: 'playlist',
      title: collection.title || undefined,
      description: (collection as any).description || undefined,
      trackCount: playlistTrackCount(collection),
      artUrls: playlistCovers(collection),
      isLlmGenerated: (collection as any).isLlmGenerated || false,
      isSystem: (collection as any).isSystem || false,
      pinned: (collection as any).pinned || false,
      backLabel,
    };
  };

  const handleJumpTile = (tile: JumpTile) => {
    const tileImage = resolveTileImage(tile);
    if (tile.type === 'playlist') {
      const pl = playlists.find((p) => p.id === tile.id);
      const artUrls = pl
        ? playlistCovers(pl)
        : (tileImage ? [tileImage] : []);
      const hero: PlaylistHeroState = {
        kind: 'playlist',
        title: tile.title,
        description: pl?.description || tile.subtitle || undefined,
        trackCount: pl && playlistTrackCount(pl),
        artUrls,
        isLlmGenerated: pl?.isLlmGenerated || false,
        isSystem: pl?.isSystem || false,
        pinned: pl?.pinned || false,
        backLabel: 'Back to Hub',
      };
      navigate(`/playlists/${tile.id}`, { state: hero });
    } else if (tile.type === 'artist') {
      // The tile may fall back to album art; the artist page's portrait takes
      // only a real artist picture.
      const hero: ArtistHeroState = {
        kind: 'artist',
        name: tile.title,
        imageUrl: tile.imageUrl || artists.find((a) => a.id === tile.id)?.image_url || undefined,
        backLabel: 'Back to Hub',
      };
      navigate(`/library/artist/${tile.id}`, { state: hero });
    } else if (tile.type === 'album') {
      const hero: AlbumHeroState = {
        kind: 'album',
        title: tile.title,
        artist: tile.subtitle || undefined,
        artUrl: tileImage || undefined,
        backLabel: 'Back to Hub',
      };
      navigate(`/library/album/${encodeURIComponent(tile.id)}`, { state: hero });
    }
  };

  /** A tile's tracks: a playlist's through the store, an album's or artist's from the library or API v1. */
  const loadEntityTracks = async (type: JumpTile['type'], id: string, options: { throwOnError?: boolean } = {}): Promise<TrackInfo[]> => {
    if (type === 'playlist') {
      try {
        return await loadPlaylistTracks(id);
      } catch (e) {
        if (options.throwOnError) throw e;
        return [];
      }
    }
    // Prefer the in-memory library; otherwise fetch the entity's tracks so
    // tiles play even before the background track list loads.
    let tracks: TrackInfo[] = library.filter((t: any) => (type === 'album' ? t.albumId : t.artistId) === id);
    if (tracks.length === 0) {
      try {
        const entity = await norsonaApiRequest<{ tracks: Track[] }>(
          `/${type === 'album' ? 'albums' : 'artists'}/${encodeURIComponent(id)}`, getAuthHeader());
        tracks = toPlayableTracks(entity.tracks || []);
      } catch (e) {
        if (options.throwOnError) throw e;
      }
    }
    if (type === 'album') {
      tracks = [...tracks].sort((a: any, b: any) => (a.discNumber || 0) - (b.discNumber || 0) || (a.trackNumber || 0) - (b.trackNumber || 0));
    }
    return tracks;
  };

  const handlePlayJumpTile = async (tile: JumpTile) => {
    const tracks = await loadEntityTracks(tile.type, tile.id);
    if (tracks.length > 0) setPlaylist(tracks, 0);
  };

  // ── Menus (right-click, the menu key, a long press) ──
  const [hubMenu, setHubMenu] = useState<HubMenu | null>(null);
  const openMenu = (target: HubMenuTarget) => (x: number, y: number) => setHubMenu({ ...target, x, y });

  /** A playlist or mix the Hub already holds the tracks of. */
  const collectionMenu = (collection: HubCollection, options: { pin?: boolean } = {}): HubMenuTarget => ({
    kind: 'tracks',
    menu: {
      title: collection.title || 'untitled playlist',
      subtitle: `${collection.tracks.length} ${collection.tracks.length === 1 ? 'track' : 'tracks'}`,
      loadTracks: () => collection.tracks,
      source: collection.id ? { kind: 'playlist', id: collection.id, name: collection.title || undefined } : null,
      noun: 'playlist',
      extra: options.pin && collection.id ? [{
        icon: collection.pinned ? <PinOff size={15} /> : <Pin size={15} />,
        label: collection.pinned ? 'Unpin' : 'Pin',
        onClick: () => handleTogglePin(collection.id!, !collection.pinned),
      }] : [],
    },
  });

  const artistMenu = (id: string, name: string): HubMenuTarget => ({
    kind: 'tracks',
    menu: {
      title: name,
      subtitle: 'artist',
      loadTracks: () => loadEntityTracks('artist', id, { throwOnError: true }),
      source: { kind: 'artist', id, name },
      noun: 'artist',
    },
  });

  const tileMenu = (tile: JumpTile): HubMenuTarget => {
    if (tile.type === 'album') return { kind: 'album', album: { id: tile.id, title: tile.title, artist: tile.subtitle || '' } };
    if (tile.type === 'artist') return artistMenu(tile.id, tile.title);
    return {
      kind: 'tracks',
      menu: {
        title: tile.title,
        subtitle: tile.subtitle || undefined,
        loadTracks: () => loadEntityTracks('playlist', tile.id, { throwOnError: true }),
        source: { kind: 'playlist', id: tile.id, name: tile.title },
        noun: 'playlist',
      },
    };
  };

  /** An artist radio is made when it's asked for; the menu's actions make it then. */
  const radioMenu = (candidate: ArtistRadioCandidate): HubMenuTarget => ({
    kind: 'tracks',
    menu: {
      title: `${candidate.artistName} radio`,
      subtitle: candidate.withArtists.length > 0 ? `with ${candidate.withArtists.join(', ')}` : undefined,
      playLabel: 'Play Radio',
      noun: 'radio',
      loadTracks: async () => {
        const playlist = await norsonaApiRequest<{ id: string }>('/hub/artist-radio', getAuthHeader(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ artistId: candidate.artistId }),
        });
        await fetchPlaylistsFromServer();
        return playlist?.id ? loadPlaylistTracks(playlist.id) : [];
      },
      source: { kind: 'radio', id: candidate.artistId, name: `${candidate.artistName} radio` },
    },
  });

  // Hub data and entity pages arrive independently. Resolve missing images
  // from reactive entity lists, then any loaded track/playlist artwork.
  const resolveTileImage = (tile: JumpTile): string | null => {
    if (tile.imageUrl) return tile.imageUrl;
    if (tile.artHash) return `/api/art?hash=${tile.artHash}${mediaAccessToken ? `&token=${mediaAccessToken}` : ''}`;
    if (tile.type === 'album') {
      // The in-memory `library` track array is empty in the main app (loaded
      // on demand only), so resolve album art from the albums entity list via
      // its representative art_hash — the same local cover URL the Albums grid
      // uses. Fall back to a track's artUrl when the library happens to be loaded.
      const album = albums.find((a) => a.id === tile.id);
      if (album?.art_hash) {
        const token = mediaAccessToken || '';
        return `/api/art?hash=${album.art_hash}${token ? `&token=${token}` : ''}`;
      }
      const t = library.find((lt) => (lt as any).albumId === tile.id);
      return t?.artUrl ?? null;
    }
    if (tile.type === 'playlist') {
      const pl = playlists.find((p) => p.id === tile.id);
      return (pl && playlistCovers(pl)[0]) ?? null;
    }
    if (tile.type === 'artist') {
      const artist = artists.find((a) => a.id === tile.id);
      if (artist?.image_url || artist?.artwork_url) return artist.image_url || artist.artwork_url || null;
      const t = library.find((lt) => (lt as any).artistId === tile.id);
      return t?.artUrl ?? null;
    }
    return null;
  };

  const handleOpenArtistRadio = async (candidate: ArtistRadioCandidate) => {
    if (radioLoadingId) return;
    setRadioLoadingId(candidate.artistId);
    try {
      const playlist = await norsonaApiRequest<{ id: string }>('/hub/artist-radio', getAuthHeader(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artistId: candidate.artistId }),
      });
      // Make the smart playlist visible to the playlist store before navigating
      await fetchPlaylistsFromServer();
      if (playlist?.id) {
        const fresh = usePlayerStore.getState().playlists.find((p) => p.id === playlist.id);
        navigate(`/playlists/${playlist.id}`, { state: buildPlaylistHero(fresh) });
      }
    } catch (e) {
      console.error('[Artist Radio] Failed', e);
    } finally {
      setRadioLoadingId(null);
    }
  };

  const fetchHubData = useCallback(async (options: { background?: boolean } = {}) => {
    try {
      const url = options.background ? '/hub?queueRefresh=false' : '/hub';
      const data = await norsonaApiRequest<any[]>(url, getAuthHeader());
      const mappedCollections = toCollections(data);
      saveHubSnapshot(userId, { collections: data || [] });

      const nextSignature = getCollectionsSignature(mappedCollections);
      const didChange = collectionsSignatureRef.current !== nextSignature;
      collectionsSignatureRef.current = nextSignature;
      setCollections((prev) => (getCollectionsSignature(prev) === nextSignature ? prev : mappedCollections));
      // System playlists are persisted server-side during the hub fetch.
      // Refresh the playlist store so PlaylistDetail can resolve them by ID.
      if (didChange) void fetchPlaylistsFromServer();
      setHubFetchError('');
    } catch (e) {
      console.error('Failed to load hub data', e);
      if (!options.background) setHubFetchError('could not load hub. check your connection and try again.');
    } finally {
      if (!options.background) setIsLoading(false);
    }
  }, [fetchPlaylistsFromServer, getAuthHeader, toCollections, userId]);

  const handleOpenSmartPlaylist = async (collection: HubCollection | null | undefined) => {
    if (!collection?.id || openingSmartPlaylistId) return;

    setOpeningSmartPlaylistId(collection.id);
    try {
      const currentPlaylists = usePlayerStore.getState().playlists;
      if (!currentPlaylists.some((playlist) => playlist.id === collection.id)) {
        await fetchPlaylistsFromServer();
      }
      const fresh = usePlayerStore.getState().playlists.find((p) => p.id === collection.id) || collection;
      navigate(`/playlists/${collection.id}`, { state: buildPlaylistHero(fresh) });
    } finally {
      setOpeningSmartPlaylistId(null);
    }
  };

  const isInitialLoading = (isLoading || isSmartLoading) && collections.length === 0 && !smartBundle;

  useEffect(() => {
    // Hub feeds come from the server; entity pagination is not a prerequisite.
    if (authToken) {
      fetchHubData();
      void fetchSmartBundle();
    } else {
      setIsLoading(false);
      setIsSmartLoading(false);
    }
  }, [fetchHubData, fetchSmartBundle, authToken]);

  useEffect(() => {
    if (!authToken || isInitialLoading) return;

    const startedAt = Date.now();
    const interval = window.setInterval(() => {
      if (Date.now() - startedAt > HUB_REFRESH_POLL_DURATION_MS) {
        window.clearInterval(interval);
        return;
      }
      void fetchHubData({ background: true });
      void fetchSmartBundle({ background: true });
    }, HUB_REFRESH_POLL_MS);

    return () => window.clearInterval(interval);
  }, [fetchHubData, fetchSmartBundle, authToken, isInitialLoading]);

  useEffect(() => {
    if (shouldAnimateCards && !isLoading) hasPlayedHubCardIntro = true;
  }, [isLoading, shouldAnimateCards]);

  const handleGeneratePlaylists = async () => {
    setIsGenerating(true);
    setGenerationError('');
    // The request waits for the LLM, which can take a minute or more.
    addToast('Regenerating hub playlists… this can take a minute.', 'info');
    try {
      const data = await norsonaApiRequest<{ skipped: boolean; reason: string | null; generated: number }>(
        '/hub/regenerate', getAuthHeader(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: true }) });
      if (data.skipped) {
        throw new Error(data.reason || 'Playlist generation was skipped.');
      }
      if (data.generated < 1) {
        throw new Error('No playlists were generated. Check your LLM configuration and genre mappings.');
      }
      await fetchHubData();
      addToast(`Hub refreshed. ${data.generated} playlist${data.generated === 1 ? '' : 's'} generated.`, 'success');
    } catch (e: any) {
      console.error('Failed to generate playlists', e);
      setGenerationError(e.message || 'Failed to generate playlists.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleTogglePin = (collectionId: string, pinned: boolean) => {
    togglePin(collectionId, pinned);
    setCollections((prev) =>
      prev.map((c) => (c.id === collectionId ? { ...c, pinned } : c))
    );
  };

  const handlePlayCollection = (tracks: TrackInfo[]) => {
    setPlaylist(tracks, 0);
  };

  const collectionSignature = useMemo(() => getCollectionsSignature(collections), [collections]);
  const smartBundleSignature = useMemo(() => getSmartBundleSignature(smartBundle), [smartBundle]);
  const { value: visibleCollections } = useCrossfadedValue(
    collections,
    collectionSignature,
    isCollectionListEmpty
  );
  const { value: visibleSmartBundle } = useCrossfadedValue(
    smartBundle,
    smartBundleSignature,
    isSmartBundleEmpty
  );
  // Only a first visit has nothing to show. Its sections then appear together,
  // so none pushes another down as it arrives.
  // The sections draw the visible copies, a render behind: until those are
  // there too, the page would be empty for a moment and jump.
  const notDrawnYet = (smartBundle && !visibleSmartBundle) || (collections.length > 0 && visibleCollections.length === 0);
  const showSkeletons = !saved && (isLoading || isSmartLoading || !!notDrawnYet);

  const aiPlaylists = visibleCollections.filter((c) => c.isLlmGenerated);
  const systemCollections = visibleCollections.filter((c) => {
    if (c.isLlmGenerated) return false;
    const id = c.id || '';
    if (!c.isSystem && !id.startsWith('engine_')) return false;
    // Vault / Up Next / Jump Back are functional surfaces, not discovery —
    // they remain accessible via /playlists but no longer crowd the Hub.
    if (id.startsWith('engine_upnext')) return false;
    if (id.startsWith('engine_jumpback')) return false;
    if (id.startsWith('engine_vault')) return false;
    return true;
  });


  return (
    <div className="page-container space-y-8">
      <HubHeader
        wordmark={wordmark}
        resumeContext={resumeContext}
        playbackState={playbackStateValue}
        onResume={(index) => { void playAtIndex(index); }}
        lastOpenedAlbum={lastOpenedAlbum}
        onOpenLastAlbum={lastOpenedAlbum ? () => {
          const hero: AlbumHeroState = {
            kind: 'album',
            title: lastOpenedAlbum.title,
            artist: lastOpenedAlbum.artist,
            artUrl: lastOpenedAlbum.artUrl,
            backLabel: 'Back to Hub',
          };
          navigate(`/library/album/${lastOpenedAlbum.id}`, { state: hero });
        } : undefined}
        onNavigateToSource={(track) => {
          if (track.albumId) {
            const hero: AlbumHeroState = {
              kind: 'album',
              title: track.album || undefined,
              artist: track.albumArtist || track.artist || undefined,
              artUrl: track.artUrl || undefined,
              backLabel: 'Back to Hub',
            };
            navigate(`/library/album/${track.albumId}`, { state: hero });
          } else if (track.artistId) {
            // No imageUrl: the track's art is an album cover, not the artist.
            const hero: ArtistHeroState = {
              kind: 'artist',
              name: track.artist || undefined,
              backLabel: 'Back to Hub',
            };
            navigate(`/library/artist/${track.artistId}`, { state: hero });
          }
        }}
        newSlides={newSlides}
        onSlideMenu={(slide, x, y) => openMenu(slide.kind === 'album'
          ? { kind: 'album', album: { id: slide.id, title: slide.title, artist: slide.artist || '' } }
          : artistMenu(slide.id, slide.title))(x, y)}
        onLastAlbumMenu={lastOpenedAlbum ? openMenu({ kind: 'album', album: { id: lastOpenedAlbum.id, title: lastOpenedAlbum.title, artist: lastOpenedAlbum.artist || '' } }) : undefined}
        onOpenSlide={(slide) => {
          if (slide.kind === 'album') {
            const hero: AlbumHeroState = { kind: 'album', title: slide.title, artist: slide.artist || undefined, artUrl: slide.art || undefined, backLabel: 'Back to Hub' };
            navigate(`/library/album/${encodeURIComponent(slide.id)}`, { state: hero });
          } else {
            const hero: ArtistHeroState = { kind: 'artist', name: slide.title, imageUrl: slide.art || undefined, backLabel: 'Back to Hub' };
            navigate(`/library/artist/${slide.id}`, { state: hero });
          }
        }}
        onRefresh={aiPlaylists.length > 0 ? handleGeneratePlaylists : undefined}
        isRefreshing={isGenerating}
      />

      {generationError && aiPlaylists.length > 0 && (
        <div className="rounded-lg border border-error/30 bg-error/10 px-4 py-3 text-sm font-medium text-[var(--color-error)]">
          {generationError}
        </div>
      )}
      {(hubFetchError || smartBundleError) && (
        <div
          role="alert"
          className="rounded-lg border border-error/30 bg-error/10 px-4 py-3 text-sm font-medium text-[var(--color-error)] flex items-center justify-between gap-3"
        >
          <span>{hubFetchError || smartBundleError}</span>
          <button
            onClick={() => {
              setHubFetchError('');
              setSmartBundleError('');
              if (hubFetchError) void fetchHubData();
              if (smartBundleError) void fetchSmartBundle();
            }}
            className="btn btn-ghost btn-sm shrink-0"
          >
            retry
          </button>
        </div>
      )}

      {showSkeletons ? (
        <JumpBackInSectionSkeleton />
      ) : visibleSmartBundle && visibleSmartBundle.jumpBackIn.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-[var(--color-text-secondary)] mb-4">
            jump back in
          </h2>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3">
            {visibleSmartBundle.jumpBackIn.slice(0, 8).map((tile, index) => (
              <AnimatedTileSlot
                key={`jump-back-in-${index}`}
                value={tile}
                signature={`${tile.type}:${tile.id}:${tile.title}:${tile.subtitle}:${tile.imageUrl || ''}:${tile.lastPlayedAt}`}
              >
                {(displayTile, phase) => (
                  <JumpTileCard
                    tile={{ ...displayTile, imageUrl: resolveTileImage(displayTile) }}
                    onActivate={handleJumpTile}
                    onPlay={handlePlayJumpTile}
                    onMenu={openMenu(tileMenu(displayTile))}
                    motionClassName={getTileMotionClassName(phase)}
                    textMotionClassName={getTileTextMotionClassName(phase)}
                  />
                )}
              </AnimatedTileSlot>
            ))}
          </div>
        </section>
      )}

      {/* For you / AI playlists. Three states:
          - loading (background refresh, no data yet) → skeleton
          - llm configured but no playlists → empty hero with "generate playlists" CTA
          - llm not configured → hide entirely; user gets the rest of the Hub
          - has playlists → rail */}
      {showSkeletons ? (
        <ForYouSectionSkeleton />
      ) : aiPlaylists.length === 0 && llmConfigured ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <h3 className="text-lg font-semibold text-[var(--color-text-primary)] mb-2 lowercase">
            no playlists yet
          </h3>
          <p className="text-sm text-[var(--color-text-secondary)] max-w-sm mb-6">
            generate your first set from your library using your configured AI model.
          </p>
          <button
            onClick={handleGeneratePlaylists}
            disabled={isGenerating || !hasLibrary}
            className="btn btn-primary btn-lg"
            aria-label="generate playlists"
          >
            {isGenerating && (
              <div className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin motion-reduce:animate-none" />
            )}
            <span>{isGenerating ? 'generating…' : 'generate playlists'}</span>
          </button>
          {generationError && (
            <p className="text-xs text-[var(--color-error)] mt-4 font-medium max-w-sm">
              {generationError}
            </p>
          )}
          {!hasLibrary && !isLibraryLoading && (
            <p className="text-xs text-[var(--color-error)] mt-4 font-medium">
              scan music into your library first
            </p>
          )}
        </div>
      ) : aiPlaylists.length > 0 ? (
        <section>
          <h2 className="text-xl sm:text-2xl font-bold text-[var(--color-text-primary)] mb-5 lowercase">
            for you
          </h2>
          <div className="rail-lift-room flex sm:grid sm:grid-cols-2 lg:grid-cols-3 overflow-x-auto snap-x snap-mandatory gap-4 sm:gap-5 lg:gap-6 hub-scroll-mobile hide-scrollbar">
            {aiPlaylists.map((collection) => (
              <HubCard
                key={collection.id}
                collection={collection}
                onOpen={() => collection.id && navigate(`/playlists/${collection.id}`, { state: buildPlaylistHero(collection) })}
                onPlay={() => handlePlayCollection(collection.tracks)}
                onPinToggle={() =>
                  collection.id && handleTogglePin(collection.id, !collection.pinned)
                }
                onMenu={openMenu(collectionMenu(collection, { pin: true }))}
                animate={shouldAnimateCards}
              />
            ))}
          </div>
        </section>
      ) : null}

      {showSkeletons ? (
        <UniqueYoursSectionSkeleton />
      ) : visibleSmartBundle && (visibleSmartBundle.wrappedYear || visibleSmartBundle.wrappedSeason || visibleSmartBundle.daylist || visibleSmartBundle.onRepeat || visibleSmartBundle.repeatRewind || visibleSmartBundle.artistRadios.length > 0) && (
        <section>
          <h2 className="text-xl sm:text-2xl font-bold text-[var(--color-text-primary)] mb-5 lowercase">
            uniquely yours
          </h2>
          <HorizontalScrollRail
            ariaLabel="uniquely yours"
            viewportClassName="flex overflow-x-auto snap-x snap-mandatory gap-3 hub-scroll-mobile hub-scroll-unique pb-1 sm:gap-5 sm:pb-2"
          >
            {visibleSmartBundle.wrappedYear && (
              <AnimatedTileSlot
                value={visibleSmartBundle.wrappedYear}
                signature={getCollectionSignature(visibleSmartBundle.wrappedYear)}
              >
                {(displayWrapped, phase) => (
                  <UniqueCard
                    kind="wrapped"
                    title={displayWrapped.title || 'Wrapped'}
                    subtitle={displayWrapped.description || undefined}
                    seed={displayWrapped.id || displayWrapped.title || undefined}
                    onClick={() => handleOpenSmartPlaylist(displayWrapped)}
                    onPlay={() => handlePlayCollection(displayWrapped.tracks)}
                    onMenu={openMenu(collectionMenu(displayWrapped))}
                    loading={openingSmartPlaylistId === displayWrapped.id}
                    coverMotionClassName={getTileMotionClassName(phase)}
                    textMotionClassName={getTileTextMotionClassName(phase)}
                  />
                )}
              </AnimatedTileSlot>
            )}
            {visibleSmartBundle.wrappedSeason && (
              <AnimatedTileSlot
                value={visibleSmartBundle.wrappedSeason}
                signature={getCollectionSignature(visibleSmartBundle.wrappedSeason)}
              >
                {(displayWrapped, phase) => (
                  <UniqueCard
                    kind="wrapped"
                    title={displayWrapped.title || 'Wrapped'}
                    subtitle={displayWrapped.description || undefined}
                    seed={displayWrapped.id || displayWrapped.title || undefined}
                    onClick={() => handleOpenSmartPlaylist(displayWrapped)}
                    onPlay={() => handlePlayCollection(displayWrapped.tracks)}
                    onMenu={openMenu(collectionMenu(displayWrapped))}
                    loading={openingSmartPlaylistId === displayWrapped.id}
                    coverMotionClassName={getTileMotionClassName(phase)}
                    textMotionClassName={getTileTextMotionClassName(phase)}
                  />
                )}
              </AnimatedTileSlot>
            )}
            {visibleSmartBundle.daylist && (
              <AnimatedTileSlot
                value={visibleSmartBundle.daylist}
                signature={getCollectionSignature(visibleSmartBundle.daylist)}
              >
                {(displayDaylist, phase) => (
                  <UniqueCard
                    kind="daylist"
                    title={displayDaylist.title || 'Daylist'}
                    subtitle={displayDaylist.description || undefined}
                    onClick={() => handleOpenSmartPlaylist(displayDaylist)}
                    onPlay={() => handlePlayCollection(displayDaylist.tracks)}
                    onMenu={openMenu(collectionMenu(displayDaylist))}
                    loading={openingSmartPlaylistId === displayDaylist.id}
                    coverMotionClassName={getTileMotionClassName(phase)}
                    textMotionClassName={getTileTextMotionClassName(phase)}
                  />
                )}
              </AnimatedTileSlot>
            )}
            {visibleSmartBundle.onRepeat && (
              <AnimatedTileSlot
                value={visibleSmartBundle.onRepeat}
                signature={getCollectionSignature(visibleSmartBundle.onRepeat)}
              >
                {(displayOnRepeat, phase) => (
                  <UniqueCard
                    kind="on-repeat"
                    title="on repeat"
                    subtitle="songs you love right now"
                    onClick={() => handleOpenSmartPlaylist(displayOnRepeat)}
                    onPlay={() => handlePlayCollection(displayOnRepeat.tracks)}
                    onMenu={openMenu(collectionMenu(displayOnRepeat))}
                    loading={openingSmartPlaylistId === displayOnRepeat.id}
                    coverMotionClassName={getTileMotionClassName(phase)}
                    textMotionClassName={getTileTextMotionClassName(phase)}
                  />
                )}
              </AnimatedTileSlot>
            )}
            {visibleSmartBundle.repeatRewind && (
              <AnimatedTileSlot
                value={visibleSmartBundle.repeatRewind}
                signature={getCollectionSignature(visibleSmartBundle.repeatRewind)}
              >
                {(displayRepeatRewind, phase) => (
                  <UniqueCard
                    kind="repeat-rewind"
                    title="repeat rewind"
                    subtitle="your past favourites"
                    onClick={() => handleOpenSmartPlaylist(displayRepeatRewind)}
                    onPlay={() => handlePlayCollection(displayRepeatRewind.tracks)}
                    onMenu={openMenu(collectionMenu(displayRepeatRewind))}
                    loading={openingSmartPlaylistId === displayRepeatRewind.id}
                    coverMotionClassName={getTileMotionClassName(phase)}
                    textMotionClassName={getTileTextMotionClassName(phase)}
                  />
                )}
              </AnimatedTileSlot>
            )}
            {visibleSmartBundle.artistRadios.map((candidate, index) => (
              <AnimatedTileSlot
                key={`artist-radio-${index}`}
                value={candidate}
                signature={`${candidate.artistId}:${candidate.artistName}:${candidate.imageUrl || ''}:${candidate.withArtists.join('|')}`}
              >
                {(displayCandidate, phase) => (
                  <UniqueCard
                    kind="artist-radio"
                    title={`${displayCandidate.artistName} radio`}
                    subtitle={
                      displayCandidate.withArtists && displayCandidate.withArtists.length > 0
                        ? `with ${displayCandidate.withArtists.join(', ')}`
                        : 'inspired by your top artist'
                    }
                    imageUrl={displayCandidate.imageUrl}
                    onClick={() => handleOpenArtistRadio(displayCandidate)}
                    onMenu={openMenu(radioMenu(displayCandidate))}
                    loading={radioLoadingId === displayCandidate.artistId}
                    coverMotionClassName={getTileMotionClassName(phase)}
                    textMotionClassName={getTileTextMotionClassName(phase)}
                  />
                )}
              </AnimatedTileSlot>
            ))}
          </HorizontalScrollRail>
        </section>
      )}

      <LiveConcertsHubSection />

      {showSkeletons ? (
        <DiscoverSectionSkeleton />
      ) : systemCollections.length > 0 ? (
        <section>
          <h2 className="text-xl sm:text-2xl font-bold text-[var(--color-text-primary)] mb-5 lowercase">
            discover
          </h2>
          <HorizontalScrollRail
            ariaLabel="discover"
            viewportClassName="flex overflow-x-auto snap-x snap-mandatory gap-3 hub-scroll-mobile hub-scroll-unique pb-1 sm:gap-5 sm:pb-2"
          >
            {systemCollections.map((collection) => (
              <AnimatedTileSlot
                key={collection.id}
                value={collection}
                signature={getCollectionSignature(collection)}
              >
                {(displayCollection, phase) => (
                  <UniqueCard
                    kind={getSystemUniqueCardKind(displayCollection)}
                    title={displayCollection.title || 'system mix'}
                    subtitle={displayCollection.description || undefined}
                    onClick={() => displayCollection.id && navigate(`/playlists/${displayCollection.id}`, { state: buildPlaylistHero(displayCollection) })}
                    onPlay={() => handlePlayCollection(displayCollection.tracks)}
                    onMenu={openMenu(collectionMenu(displayCollection))}
                    coverMotionClassName={getTileMotionClassName(phase)}
                    textMotionClassName={getTileTextMotionClassName(phase)}
                  />
                )}
              </AnimatedTileSlot>
            ))}
          </HorizontalScrollRail>
        </section>
      ) : null}

      {hubMenu?.kind === 'album' && (
        <AlbumContextMenu album={hubMenu.album} position={hubMenu} onClose={() => setHubMenu(null)} />
      )}
      {hubMenu?.kind === 'tracks' && (
        <TracksContextMenu {...hubMenu.menu} position={hubMenu} onClose={() => setHubMenu(null)} />
      )}
    </div>
  );
};
