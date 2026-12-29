import React, { useState } from 'react';
import { Disc3, Headphones, MoreHorizontal } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import type { TrackInfo } from '../../utils/fileSystem';
import { formatTime } from '../../utils/formatTime';
import { ContextMenuTarget } from '../ContextMenuTarget';
import { NowPlayingBars } from '../now-playing/NowPlayingBars';
import { useNowPlayingState } from '../../hooks/useNowPlaying';
import { CoverImg } from '../CoverImg';

/** "1.2M", "34K", "980" from a count sent as text. */
export function formatCompactCount(raw?: string): string | null {
  if (!raw) return null;
  const value = parseInt(raw, 10);
  if (!Number.isFinite(value)) return null;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return value.toLocaleString();
}

export interface PopularTrackEntry {
  track: TrackInfo;
  rank: number;
  /** Plays or listens, as text (Last.fm sends them so). */
  playcount?: string;
  listeners?: string;
}

export const PopularTracksLoading = () => (
  <section className="mb-12" aria-label="Loading popular tracks" aria-busy="true">
    <h2 className="mb-4 md:mb-6 border-b border-[var(--glass-border)] pb-2 font-semibold text-xl tracking-wide text-[var(--color-text-secondary)]">Popular in your library</h2>
    <div className="h-10 mb-1 border-b border-[var(--glass-border)]" />
    {Array.from({ length: 5 }, (_, i) => (
      <div key={i} aria-hidden="true" className="my-0.5 flex items-center gap-3 py-2 pl-9 md:pl-16 border-b border-[var(--glass-border)]">
        <div className="h-10 w-10 md:h-11 md:w-11 rounded-lg bg-[var(--color-surface-variant)]" />
        <div className="h-4 w-1/3 rounded bg-[var(--color-surface-variant)]" />
      </div>
    ))}
  </section>
);

// Columns: with an Album column (label pages), or without one when the
// album is the line under the title (artist pages).
const COLUMNS_WITH_ALBUM = 'grid-cols-[24px_44px_minmax(0,1fr)_32px] md:grid-cols-[34px_45px_minmax(0,1.7fr)_minmax(160px,1fr)_120px_56px_40px]';
const COLUMNS_ALBUM_BELOW = 'grid-cols-[24px_44px_minmax(0,1fr)_32px] md:grid-cols-[34px_45px_minmax(0,1fr)_120px_56px_40px]';

/**
 * "Popular in your library" on artist and label pages: the most played songs
 * the library has, five at first and up to ten, with their plays or listens.
 * A row plays the list from that song; each row has the track menu.
 */
export const PopularTracksSection: React.FC<{
  entries: PopularTrackEntry[];
  /** The counts column's heading: "Last.fm plays", "ListenBrainz". */
  countLabel: string;
  /** The word after a count: "plays", "listens". */
  playsWord: string;
  onPlay: (startIndex: number) => void;
  /** The line under the title: the artist (default), or the album on the artist's own page. */
  subtitle?: 'artist' | 'album';
}> = ({ entries, countLabel, playsWord, onPlay, subtitle = 'artist' }) => {
  const albumBelow = subtitle === 'album';
  const columns = albumBelow ? COLUMNS_ALBUM_BELOW : COLUMNS_WITH_ALBUM;
  const [popularExpanded, setPopularExpanded] = useState(false);
  const openContextMenu = usePlayerStore((s) => s.openContextMenu);
  const playbackState = useNowPlayingState();
  const currentTrackId = usePlayerStore((s) => s.currentIndex !== null ? s.playlist[s.currentIndex]?.id ?? null : null);
  if (entries.length === 0) return null;
  return (
    <section className="mb-12">
            <div className="flex items-center justify-between gap-4 mb-4 md:mb-6 border-b border-[var(--glass-border)] pb-2">
                <h2 className="font-semibold text-xl tracking-wide text-[var(--color-text-secondary)] flex items-center gap-2">
                    Popular in your library
                </h2>
            </div>

            {/* Column headers */}
            <div className={`track-list-heading ${columns}`}>
                <div className="text-center md:text-left">#</div>
                <div aria-hidden="true" />
                <div>Title</div>
                {!albumBelow && <div className="hidden md:block">Album</div>}
                <div className="hidden md:block">{countLabel}</div>
                <div className="hidden md:block text-right">Time</div>
                <div aria-hidden="true" />
            </div>

            <div className="space-y-0.5">
                {entries.slice(0, popularExpanded ? 10 : 5).map(({ track, rank, playcount, listeners }, index) => {
                    const isCurrentPopular = track.id === currentTrackId;
                    return (
                    <ContextMenuTarget
                        key={track.id}
                        onOpenMenu={(x, y) => openContextMenu(track, x, y)}
                        onClick={() => onPlay(index)}
                        className={`track-row ${columns} group ${isCurrentPopular ? 'is-current' : ''}`}
                    >
                        {/* Rank */}
                        <div className="track-row-number">
                            {isCurrentPopular && playbackState !== 'stopped' ? (
                                <NowPlayingBars state={playbackState === 'playing' ? 'playing' : 'paused'} />
                            ) : (
                                rank
                            )}
                        </div>

                        {/* Art */}
                        <div className="track-row-cover">
                            {track.artUrl ? (
                                <CoverImg src={track.artUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                            ) : (
                                <div className="flex h-full w-full items-center justify-center">
                                    <Disc3 className="h-5 w-5 text-[var(--color-text-muted)] opacity-40" />
                                </div>
                            )}
                        </div>

                        {/* Title + artist */}
                        <div className="min-w-0">
                            <span className="track-row-title">
                                {track.title || track.path.split(/[\\/]/).pop()}
                            </span>
                            <span className="track-row-artist">
                                {albumBelow
                                    ? (track.album || '--')
                                    : (track.artist || track.albumArtist || 'Unknown Artist')}
                            </span>
                        </div>

                        {/* Album */}
                        {!albumBelow && (
                            <div className="hidden md:block min-w-0">
                                <span className="track-row-album">
                                    {track.album || '--'}
                                </span>
                            </div>
                        )}

                        {/* Last.fm plays or ListenBrainz listens */}
                        <div className="hidden md:flex items-center gap-1 text-sm text-[var(--color-text-muted)] tabular-nums">
                            {(playcount || listeners) ? (
                                <>
                                    <Headphones className="w-3.5 h-3.5 shrink-0" />
                                    <span>{formatCompactCount(playcount) || formatCompactCount(listeners)}</span>
                                    <span className="text-xs">{playcount ? playsWord : 'listeners'}</span>
                                </>
                            ) : '--'}
                        </div>

                        {/* Duration */}
                        <div className="track-row-time hidden md:block">
                            {formatTime(track.duration, '--:--')}
                        </div>

                        {/* Menu, as on album rows */}
                        <div className="flex justify-end">
                            <button
                                type="button"
                                aria-label={`More options for ${track.title || 'track'}`}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    openContextMenu(track, e.clientX, e.clientY);
                                }}
                                className="opacity-50 md:opacity-0 md:group-hover:opacity-100 text-[var(--color-text-muted)] hover:text-[var(--color-primary)] hover:bg-black/5 dark:hover:bg-white/10 rounded-md transition-ui p-1.5 focus:opacity-100"
                            >
                                <MoreHorizontal size={18} />
                            </button>
                        </div>
                    </ContextMenuTarget>
                    );
                })}
            </div>

            {entries.length > 5 && (
                <button
                    onClick={() => setPopularExpanded(e => !e)}
                    className="mt-3 w-full py-2 text-xs font-semibold uppercase tracking-widest text-[var(--color-text-muted)] hover:text-[var(--color-primary)] transition-colors"
                >
                    {popularExpanded
                        ? 'See less'
                        : `See ${entries.length - 5} more`}
                </button>
            )}
        </section>
  );
};
