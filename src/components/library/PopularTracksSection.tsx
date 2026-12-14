import React, { useState } from 'react';
import { Disc3, Headphones, MoreHorizontal } from 'lucide-react';
import { usePlayerStore } from '../../store/index';
import type { TrackInfo } from '../../utils/fileSystem';
import { formatTime } from '../../utils/formatTime';
import { ContextMenuTarget } from '../ContextMenuTarget';
import { NowPlayingBars } from '../now-playing/NowPlayingBars';
import { useNowPlayingState } from '../../hooks/useNowPlaying';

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
}> = ({ entries, countLabel, playsWord, onPlay }) => {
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
            <div className="grid grid-cols-[24px_40px_minmax(0,1fr)_32px] md:grid-cols-[34px_52px_minmax(0,1.7fr)_minmax(160px,1fr)_120px_56px_40px] gap-2 md:gap-3 px-1.5 md:px-4 py-3 border-b border-black/5 dark:border-white/10 font-semibold text-xs uppercase tracking-wider text-[var(--color-text-muted)] mb-1">
                <div className="text-center md:text-left">#</div>
                <div aria-hidden="true" />
                <div>Title</div>
                <div className="hidden md:block">Album</div>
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
                        className={`grid grid-cols-[24px_40px_minmax(0,1fr)_32px] md:grid-cols-[34px_52px_minmax(0,1.7fr)_minmax(160px,1fr)_120px_56px_40px] gap-2 md:gap-3 px-1.5 md:px-4 py-2 border-b border-black/5 dark:border-white/5 cursor-pointer items-center transition-ui duration-200 hover:bg-black/5 dark:hover:bg-white/5 rounded-lg my-0.5 group ${isCurrentPopular ? 'bg-primary/5' : ''}`}
                    >
                        {/* Rank */}
                        <div className="flex items-center justify-center md:justify-start text-[var(--color-text-muted)] group-hover:text-[var(--color-primary)] transition-colors text-sm tabular-nums">
                            {isCurrentPopular && playbackState !== 'stopped' ? (
                                <NowPlayingBars state={playbackState === 'playing' ? 'playing' : 'paused'} />
                            ) : (
                                rank
                            )}
                        </div>

                        {/* Art */}
                        <div className="h-10 w-10 md:h-11 md:w-11 shrink-0 overflow-hidden rounded-lg border border-black/10 dark:border-white/10 bg-black/10 dark:bg-white/10">
                            {track.artUrl ? (
                                <img src={track.artUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                            ) : (
                                <div className="flex h-full w-full items-center justify-center">
                                    <Disc3 className="h-5 w-5 text-[var(--color-text-muted)] opacity-40" />
                                </div>
                            )}
                        </div>

                        {/* Title + artist */}
                        <div className="min-w-0">
                            <span className="block truncate text-sm md:text-base font-medium text-[var(--color-text-primary)] group-hover:text-[var(--color-primary)] transition-colors">
                                {track.title || track.path.split(/[\\/]/).pop()}
                            </span>
                            <span className="block text-xs text-[var(--color-text-muted)] mt-0.5 truncate">
                                {track.artist || track.albumArtist || 'Unknown Artist'}
                            </span>
                        </div>

                        {/* Album */}
                        <div className="hidden md:block min-w-0">
                            <span className="block truncate text-sm text-[var(--color-text-secondary)]">
                                {track.album || '--'}
                            </span>
                        </div>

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
                        <div className="hidden md:block text-[var(--color-text-muted)] text-sm tabular-nums text-right">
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
