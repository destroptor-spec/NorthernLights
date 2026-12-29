import { usePlayerStore } from '../store/index';
import { useFollowedDeviceLabel } from '../hooks/useFollowedDeviceName';
import { useDisplayedPlaying } from '../hooks/useDisplayedPlaying';
import { useDisplayedVolume } from '../hooks/useDisplayedVolume';
import { hasNextTrack } from '../utils/queue';
import { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { X, Infinity as InfinityIcon, ListMusic, ListX, ChevronUp, FileText, History } from 'lucide-react';
import ProgressBar from './ProgressBar';
import { useGuestMay } from '../hooks/useGuestMay';
import { useSwipe } from '../hooks/useSwipe';
import { castManager } from '../utils/CastManager';
import { LyricsPanel } from './LyricsPanel';
import { LoveButton } from './LoveButton';
import { IconNext, IconPause, IconPlay, IconPrev, IconRepeatAll, IconRepeatOne, IconShuffle } from './icons/PlayerIcons';
import { useDominantColor, NOW_PLAYING_PALETTE_QUALITY } from '../hooks/useDominantColor';
import { buildBloomGradient } from '../utils/coverGradient';
import { useTrackMusicVideo } from '../hooks/useTrackMusicVideo';
import MobileNowPlayingVideo, { type VideoPhase } from './MobileNowPlayingVideo';
import { QueueList, useClearQueueWithUndo, type QueueListHandle } from './QueueList';
import { RecentlyPlayedList } from './RecentlyPlayedList';
import { queueSourceName } from '../utils/queueSections';
import { ConnectButton } from './ConnectMenu';
import { hardwareKeysControlCastVolume } from '../utils/castVolumeKeys';
import { CoverImg } from './CoverImg';

interface MobileNowPlayingProps {
  onClose: () => void;
  isOpen?: boolean;
}

type CrossfadeLayer = { key: number; value: string; animate: boolean };

// Stacked-layer cross-fade: when `value` changes, fade a new layer in over the
// previous ones so a backdrop morphs from track to track instead of hard-cutting.
// The first layer shows instantly; `prune(key)` drops the covered layers once
// the incoming one is fully faded in.
//
// Invariants that keep the backdrop from ever popping:
// - layers[0] is always fully opaque (the initial instant layer, or a layer
//   whose fade-in completed). It never leaves until a newer layer has fully
//   faded in over it.
// - A change mid-fade STACKS ([base, oldest-fading, newcomer] max) instead of
//   discarding the fading layer — discarding hard-cut its partial opacity away
//   (visible when skipping a track and straight back). When a fourth value
//   lands, the NEWEST intermediate is the one replaced: it has barely faded in,
//   while the oldest fading layer may be near-opaque.
// - prune ignores keys that are no longer mounted: an animationend can race a
//   value change within one React batch, and blindly filtering by key could
//   strip the opaque base from under a barely-visible newcomer — the whole
//   surface (e.g. the bottom scrim) blinked away, then slowly faded back.
function useCrossfadeLayers(value: string | null | undefined) {
  const keyRef = useRef(0);
  const lastRef = useRef(value);
  const [layers, setLayers] = useState<CrossfadeLayer[]>(
    () => (value ? [{ key: 0, value, animate: false }] : []),
  );
  useEffect(() => {
    if (lastRef.current === value) return; // initial mount / no change
    lastRef.current = value;
    if (!value) { setLayers([]); return; }
    keyRef.current += 1;
    const key = keyRef.current;
    setLayers((prev) => {
      // First layer ever (e.g. art arrives after mount) is an instant, opaque base.
      if (prev.length === 0) return [{ key, value, animate: false }];
      // Opaque base and the oldest still-fading layer stay put (their animations
      // keep running — same keys, so React preserves the elements); the newcomer
      // fades in on top. Any newer intermediate (prev[2]) is the one replaced.
      return [...prev.slice(0, 2), { key, value, animate: true }];
    });
  }, [value]);
  const prune = (key: number) =>
    setLayers((prev) => {
      // Stale event for a layer that was replaced mid-fade — never prune by a
      // key that isn't mounted, it could drop the opaque base under a
      // just-mounted transparent newcomer.
      if (!prev.some((l) => l.key === key)) return prev;
      return prev.filter((l) => l.key >= key);
    });
  return [layers, prune] as const;
}

// How long a track must stay current before the backdrop starts morphing to
// its colors. Rapid skips reset the hold, so no cross-fade even begins until
// the user settles — the slow cinematic morph never has to survive skipping.
const BLOOM_HOLD_MS = 1000;

// Hold a changing value until it has been stable for `holdMs`. The initial
// value passes through immediately (the sheet paints its colors on the very
// first frame); later changes wait out the hold. The hold also absorbs the
// async palette landing a beat after a cold (never-extracted) cover.
function useSettledValue<T>(value: T, holdMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (Object.is(value, settled)) return;
    const timer = window.setTimeout(() => setSettled(value), holdMs);
    return () => window.clearTimeout(timer);
  }, [value, settled, holdMs]);
  return settled;
}

// The bloom cross-fades art + glows together as ONE layer, so both travel in a
// single string value. artUrl never contains a newline; the gradient is a
// single-line CSS string.
function packBloomValue(artUrl: string, gradient: string): string {
  return `${artUrl}\n${gradient}`;
}

function unpackBloomValue(value: string): [artUrl: string, gradient: string] {
  const split = value.indexOf('\n');
  return [value.slice(0, split), value.slice(split + 1)];
}

const MobileNowPlaying: React.FC<MobileNowPlayingProps> = ({ onClose, isOpen = true }) => {
  const playlist = usePlayerStore((s) => s.playlist);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const playbackState = usePlayerStore((s) => s.playbackState);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const pause = usePlayerStore((s) => s.pause);
  const resume = usePlayerStore((s) => s.resume);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const canSkipNext = usePlayerStore(hasNextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const repeat = usePlayerStore((s) => s.repeat);
  const cycleRepeat = usePlayerStore((s) => s.cycleRepeat);
  const isInfinityMode = usePlayerStore((s) => s.isInfinityMode);
  const toggleInfinityMode = usePlayerStore((s) => s.toggleInfinityMode);
  // A guest in a gig: its level decides (no text, as elsewhere). Repeat and
  // shuffle are queue settings; Infinity starts new music.
  const mayTransport = useGuestMay('transport');
  const mayQueue = useGuestMay('queue');
  const mayReplace = useGuestMay('replace');
  const audioOutputActive = usePlayerStore((s) => s.audioOutputActive);
  const audioOutputDeviceLabel = usePlayerStore((s) => s.audioOutputDeviceLabel);
  const { volume, remote: remoteVolume, locked: volumeLocked } = useDisplayedVolume();
  const followedDeviceLabel = useFollowedDeviceLabel();
  const followedSilent = usePlayerStore((s) => !!s.sessionFollow?.silent);
  const setVolume = usePlayerStore((s) => s.setVolume);

  const [castConnected, setCastConnected] = useState(castManager.isConnected());
  const [castDeviceName, setCastDeviceName] = useState(() => castManager.isConnected() ? castManager.getCastDeviceName() : '');
  const [showLyrics, setShowLyrics] = useState(false);
  const currentTrack = currentIndex !== null ? playlist[currentIndex] : null;
  const trackIdentity = currentTrack?.queueEntryId || currentTrack?.id || currentTrack?.path || 'current-track';
  const colorSeedTracks = useMemo(() => currentTrack ? [currentTrack] : [], [currentTrack]);
  const { bgColor, colors } = useDominantColor(colorSeedTracks, { quality: NOW_PLAYING_PALETTE_QUALITY });

  // The one animated colored surface: blurred cover art + palette glows, packed
  // into a single value so they always morph together. Held for BLOOM_HOLD_MS
  // after a track change, then cross-faded once as a whole opaque layer.
  const bloomValue = useMemo(
    () => packBloomValue(currentTrack?.artUrl ?? '', buildBloomGradient(trackIdentity, colors, bgColor)),
    [currentTrack?.artUrl, trackIdentity, colors, bgColor],
  );
  const settledBloom = useSettledValue(bloomValue, BLOOM_HOLD_MS);
  const [bloomLayers, pruneBloom] = useCrossfadeLayers(settledBloom);

  // Matched YouTube music video for the current track (mobile-only, gated).
  const { videoId } = useTrackMusicVideo(currentTrack);
  const [videoPhase, setVideoPhase] = useState<VideoPhase>('none');
  // New track → drop back to the cover until its video (if any) buffers in.
  useEffect(() => { setVideoPhase('none'); }, [trackIdentity]);

  useEffect(() => {
    const unsubscribe = castManager.addStateChangeListener((state) => {
      const connected = state === 'CONNECTED';
      setCastConnected(connected);
      if (connected) {
        setCastDeviceName(castManager.getCastDeviceName());
      } else {
        setCastDeviceName('');
      }
    });
    return unsubscribe;
  }, []);

  // On modern Android the phone's hardware volume keys reach the receiver, so
  // the sheet stays sliderless while casting. Everywhere else (older/unpatched
  // Android, no UA-CH, desktop) show an on-screen cast volume slider.
  const [showCastVolume, setShowCastVolume] = useState(false);
  useEffect(() => {
    if (!castConnected) {
      setShowCastVolume(false);
      return;
    }
    let cancelled = false;
    void hardwareKeysControlCastVolume().then((keysWork) => {
      if (!cancelled) setShowCastVolume(!keysWork);
    });
    return () => { cancelled = true; };
  }, [castConnected]);

  const isPlaying = useDisplayedPlaying();

  const handlePlayPause = () => {
    if (playlist.length === 0) return;
    if (isPlaying) pause();
    else if (currentIndex === null) usePlayerStore.getState().playAtIndex(0);
    else resume();
  };

  // The sheet's content is a two-page scroller: page 1 = now playing, page 2 =
  // the queue panel below the fold. The swipe-down-to-close gesture only fires
  // while the scroller sits at its top page — inside the queue a downward
  // flick is a scroll, never a dismiss.
  const scrollerRef = useSwipe<HTMLDivElement>({
    onSwipeDown: () => {
      if ((scrollerRef.current?.scrollTop ?? 0) <= 8) onClose();
    },
    threshold: 80,
  });
  const pageRef = useRef<HTMLDivElement>(null);
  const queueListWrapRef = useRef<HTMLDivElement>(null);
  const queueListRef = useRef<QueueListHandle>(null);
  const clearQueue = useClearQueueWithUndo();
  // The tabs at the queue's foot, as on desktop: the queue, or recently played.
  const [queueTab, setQueueTab] = useState<'queue' | 'recent'>('queue');
  const getScroller = useCallback(() => scrollerRef.current, [scrollerRef]);

  // Offset of the queue list inside the scroller (≈ page 1's height) — the
  // virtualizer needs it as scrollMargin. Re-measure when page 1 resizes
  // (rotation, short screens where the controls overflow one viewport).
  const [queueOffset, setQueueOffset] = useState(0);
  useLayoutEffect(() => {
    const measure = () => setQueueOffset(queueListWrapRef.current?.offsetTop ?? 0);
    measure();
    const page = pageRef.current;
    if (!page || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    return () => observer.disconnect();
  }, []);

  // "Playing from <album / playlist>" under the queue's heading: what was
  // started, not the tracks queued by hand or Infinity's picks.
  const queueSource = usePlayerStore((state) => state.queueSource);
  const playingFrom = useMemo(
    () => queueSourceName(queueSource, playlist.filter((track) => !track.queued && !track.isInfinity)),
    [queueSource, playlist],
  );
  const chooseQueueTab = (tab: 'queue' | 'recent') => {
    if (tab === queueTab) return;
    setQueueTab(tab);
    // To the top of the panel, not wherever the other list was.
    scrollerRef.current?.scrollTo({ top: queueOffset });
  };

  const prefersReducedMotion = () =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const scrollToNowPlaying = () => {
    scrollerRef.current?.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  };

  // Queue button: jump between the two pages. Landing centers the current
  // track so it clears the queue panel's sticky header.
  const handleQueueButton = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (scroller.scrollTop > scroller.clientHeight / 2) {
      scroller.scrollTo({ top: 0, behavior });
    } else if (currentIndex !== null && queueTab === 'queue') {
      queueListRef.current?.scrollToIndex(currentIndex, { align: 'center', behavior });
    } else {
      scroller.scrollTo({ top: queueOffset, behavior });
    }
  };

  if (!currentTrack) return null;

  return (
    <div
      className="mobile-now-playing-shell md:hidden"
      data-playing={isPlaying}
      data-buffering={isBuffering}
      data-state={isOpen ? 'open' : 'closing'}
      data-video={videoId ? videoPhase : 'none'}
    >
      {/* Two-page scroller: the now-playing page fills the frame; the queue
          panel sits below the fold and is revealed by scrolling down. The
          backdrop (bloom, video, scrim) lives inside page 1, so the whole
          page-1 visual slides up as one unit. */}
      <div ref={scrollerRef} className="mobile-now-scroll">
        <div ref={pageRef} className="mobile-now-page">

      {/* Aurora bloom — the one animated colored surface: blurred cover art
          with palette glows, cross-faded as whole opaque layers once per
          settled track. The container's fixed envelope opacity plus the static
          neutral scrim (page ::after) bound its intensity, so no cover can
          break text contrast. Rides inside page 1 and scrolls away with the
          controls. */}
      <div className="mobile-now-bloom" aria-hidden="true">
        {bloomLayers.map((layer) => {
          const [artUrl, gradient] = unpackBloomValue(layer.value);
          return (
            <div
              key={layer.key}
              className={`mobile-now-bloom-layer${layer.animate ? ' mobile-now-bloom-layer--fade' : ''}`}
              // Once a faded-in layer is fully opaque, drop everything beneath
              // it (each layer is an opaque composite, so covered layers are
              // invisible; pruning frees their compositor textures).
              onAnimationEnd={() => pruneBloom(layer.key)}
            >
              {artUrl && <img src={artUrl} alt="" className="mobile-now-bloom-art" />}
              <div className="mobile-now-bloom-tint" style={{ background: gradient }} />
            </div>
          );
        })}
      </div>

      {/* Muted background music video (fades in when buffered); scrolls with
          page 1 like the bloom. */}
      {videoId && (
        <div className="mobile-now-video" aria-hidden="true">
          <MobileNowPlayingVideo key={trackIdentity} videoId={videoId} onPhaseChange={setVideoPhase} />
        </div>
      )}

      {/* Safe area top spacer */}
      <div style={{ height: 'var(--safe-area-top)' }} />

      {/* Header */}
      <div className="mobile-now-playing-header">
        <button
          type="button"
          onClick={onClose}
          className="mobile-player-control-btn mobile-player-control-btn-sm"
          aria-label="Close now playing"
        >
          <X size={18} />
        </button>
        {/* The heading says where the music plays, and nothing when it
            plays right here: another device this one follows, the Cast
            device, or a selected output. Choosing is in Connect. */}
        <div className="mobile-now-playing-heading">
          {!castConnected && followedDeviceLabel ? (
            <span className={`mobile-now-heading-line mobile-now-heading-device${followedSilent ? ' is-silent' : ''}`}>
              {followedDeviceLabel}
            </span>
          ) : castConnected && castDeviceName ? (
            <span className="mobile-now-heading-line mobile-now-heading-device">
              Playing on {castDeviceName}
            </span>
          ) : audioOutputActive ? (
            <span className="mobile-now-heading-line mobile-now-heading-device">
              Playing on {audioOutputDeviceLabel || 'selected output'}
            </span>
          ) : null}
        </div>
        {currentTrack ? (
          <LoveButton track={currentTrack} size={18} className="mobile-player-control-btn mobile-player-control-btn-sm mobile-player-love-btn" />
        ) : (
          <div className="w-9" />
        )}
      </div>

      {/* Main content */}
      <div className="mobile-now-playing-content">
        {/* Album Art or Lyrics */}
        {showLyrics ? (
          <div className="mobile-now-lyrics-card" key={`lyrics-${trackIdentity}`}>
            <LyricsPanel
              trackName={currentTrack.title || currentTrack.path.split(/[\\/]/).pop() || ''}
              artistName={currentTrack.artist || ''}
              isVisible={showLyrics}
              onClose={() => setShowLyrics(false)}
            />
          </div>
        ) : (
          <div className="mobile-now-art" key={`art-${trackIdentity}`}>
            {currentTrack.artUrl ? (
              <CoverImg
                src={currentTrack.artUrl}
                alt=""
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-[var(--color-text-muted)]">
                <IconPlay />
              </div>
            )}
          </div>
        )}

        {/* Track Info */}
        <div className="mobile-now-track-info" key={`info-${trackIdentity}`}>
          <h2 className="mobile-now-title">
            {currentTrack.title || currentTrack.path.split(/[\\/]/).pop()}
          </h2>
          <p className="mobile-now-artist">
            {/* Opens the artist page; navigating closes Now Playing (MobileMiniPlayer). */}
            {currentTrack.artistId ? (
              <Link to={`/library/artist/${currentTrack.artistId}`} className="mobile-now-artist-link">
                {currentTrack.artist || 'Unknown Artist'}
              </Link>
            ) : (currentTrack.artist || 'Unknown Artist')}
          </p>
          {currentTrack.album && (
            <p className="mobile-now-album">
              {currentTrack.album}
            </p>
          )}
        </div>

        {/* Progress Bar */}
        <div className="mobile-now-progress">
          <ProgressBar />
        </div>

        {/* Cast volume: on modern Android the hardware volume keys reach the
            receiver (external changes sync back via CastManager's
            VOLUME_LEVEL_CHANGED listener), so no on-screen control renders.
            Platforms without that routing get this slider instead. The
            hardware keys never reach a device this one controls, so that
            one's volume always gets the slider. */}
        {((castConnected && showCastVolume) || remoteVolume) && (
          <div className="mobile-now-volume">
            <div className="mobile-now-volume-label">
              <span>{remoteVolume ? 'Volume' : 'Cast volume'}</span>
              <span className="text-[var(--color-primary)]">{Math.round(volume * 100)}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={volume}
              onChange={(event) => setVolume(parseFloat(event.target.value))}
              disabled={volumeLocked}
              className="mobile-now-volume-slider"
              aria-label={remoteVolume ? 'Volume' : 'Cast volume'}
            />
          </div>
        )}

        {/* Transport Controls */}
        <div className="mobile-now-transport">
          <button
            type="button"
            onClick={toggleShuffle}
            disabled={!mayQueue}
            aria-label={shuffle ? 'Turn shuffle off' : 'Turn shuffle on'}
            aria-pressed={shuffle}
            className={`mobile-player-control-btn mobile-player-control-btn-md ${shuffle ? 'is-active' : ''}`}
          >
            <IconShuffle />
          </button>

          <button
            type="button"
            onClick={prevTrack}
            disabled={!mayTransport}
            aria-label="Previous track"
            className="mobile-player-control-btn mobile-player-control-btn-lg"
          >
            <IconPrev />
          </button>

          <button
            type="button"
            onClick={handlePlayPause}
            aria-label={isBuffering ? 'Loading' : isPlaying ? 'Pause' : 'Play'}
            className="mobile-player-play-btn mobile-player-play-btn-lg"
            disabled={isBuffering || !mayTransport}
          >
            {isBuffering ? (
              <svg className="mobile-player-spinner" width="28" height="28" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" opacity="0.25" />
                <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
              </svg>
            ) : isPlaying ? <IconPause /> : <IconPlay />}
          </button>

          <button
            type="button"
            onClick={() => void nextTrack()}
            disabled={!canSkipNext || !mayTransport}
            aria-label="Next track"
            className="mobile-player-control-btn mobile-player-control-btn-lg"
          >
            <IconNext />
          </button>

          <button
            type="button"
            onClick={cycleRepeat}
            disabled={!mayQueue}
            aria-label={repeat === 'one' ? 'Repeat one is on. Cycle repeat' : repeat === 'all' ? 'Repeat all is on. Cycle repeat' : 'Repeat is off. Cycle repeat'}
            aria-pressed={repeat !== 'none'}
            className={`mobile-player-control-btn mobile-player-control-btn-md ${repeat !== 'none' ? 'is-active' : ''}`}
          >
            {repeat === 'one' ? <IconRepeatOne /> : <IconRepeatAll />}
          </button>
        </div>

        {/* Secondary controls row */}
        <div className="mobile-now-secondary-controls">
          <button
            type="button"
            onClick={handleQueueButton}
            aria-label="Show play queue"
            className="mobile-player-control-btn mobile-player-control-btn-sm"
          >
            <ListMusic size={20} />
          </button>

          <button
            type="button"
            onClick={() => setShowLyrics(!showLyrics)}
            aria-label={showLyrics ? 'Hide lyrics' : 'Show lyrics'}
            aria-pressed={showLyrics}
            className={`mobile-player-pill-btn ${showLyrics ? 'is-active' : ''}`}
          >
            <FileText size={16} />
            Lyrics
          </button>

          <button
            type="button"
            onClick={toggleInfinityMode}
            disabled={!mayReplace}
            aria-label={isInfinityMode ? 'Turn Infinity Mode off' : 'Turn Infinity Mode on'}
            aria-pressed={isInfinityMode}
            className={`mobile-player-pill-btn ${isInfinityMode ? 'is-active' : ''}`}
          >
            <InfinityIcon size={16} />
            Infinity
          </button>

          <ConnectButton className="mobile-player-control-btn mobile-player-control-btn-sm" iconSize={22} />
        </div>
      </div>

      {/* Safe area bottom spacer */}
      <div style={{ height: 'var(--safe-area-bottom)' }} />

        </div>

        {/* Queue panel below the fold: an opaque panel that follows page 1
            (and its backdrop) up from below the fold (snap settles on either
            page). Virtualized against the outer scroller so long queues stay
            cheap. */}
        <section className="mobile-now-queue" aria-label="Play queue">
          <div className="mobile-now-queue-header">
            <button
              type="button"
              onClick={scrollToNowPlaying}
              className="mobile-player-control-btn mobile-player-control-btn-sm"
              aria-label="Back to now playing"
            >
              <ChevronUp size={18} />
            </button>
            <div className="mobile-now-playing-heading">
              <span>{queueTab === 'queue' ? 'Queue' : 'Recently played'}</span>
              {queueTab === 'queue' && playingFrom && (
                <span className="mobile-now-queue-from">Playing from {playingFrom}</span>
              )}
            </div>
            <button
              type="button"
              onClick={clearQueue}
              disabled={playlist.length === 0 || queueTab !== 'queue'}
              className="mobile-player-control-btn mobile-player-control-btn-sm"
              aria-label="Clear queue"
              style={queueTab === 'queue' ? undefined : { visibility: 'hidden' }}
            >
              <ListX size={18} />
            </button>
          </div>
          <div ref={queueListWrapRef} className="mobile-now-queue-list">
            {queueTab === 'queue' ? (
              <QueueList
                ref={queueListRef}
                getScrollElement={getScroller}
                scrollMargin={queueOffset}
                listClassName="px-3 pb-2"
                touch
                upcoming
              />
            ) : (
              <RecentlyPlayedList active getScrollElement={getScroller} touch className="px-3 pb-2" />
            )}
          </div>
          {/* At the queue's foot, as on desktop; stays in view while the queue scrolls. */}
          <div className="mobile-now-queue-tabs">
            <div className="queue-tabs" role="tablist" aria-label="Queue or recently played">
              <button type="button" role="tab" aria-selected={queueTab === 'queue'} className="queue-tab" onClick={() => chooseQueueTab('queue')}>
                <ListMusic size={15} aria-hidden="true" />
                Queue
              </button>
              <button type="button" role="tab" aria-selected={queueTab === 'recent'} className="queue-tab" onClick={() => chooseQueueTab('recent')}>
                <History size={15} aria-hidden="true" />
                Recently played
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

export default MobileNowPlaying;
