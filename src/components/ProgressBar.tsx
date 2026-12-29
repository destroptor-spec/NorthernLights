import { usePlayerStore } from '../store/index';
import { usePlaybackTimeStore } from '../store/playbackTime';
import { playbackManager } from '../utils/PlaybackManager';
import { WaveformProgressBar } from './WaveformProgressBar';
import { formatTime } from '../utils/formatTime';
import React from 'react';
import { useGuestMay } from '../hooks/useGuestMay';

const ProgressBarImpl = () => {
  const castPlaybackStatus = usePlayerStore((state) => state.castPlaybackStatus);
  const currentTime = usePlaybackTimeStore((state) => state.currentTime);
  const duration = usePlaybackTimeStore((state) => state.duration);
  const playlist = usePlayerStore((state) => state.playlist);
  const currentIndex = usePlayerStore((state) => state.currentIndex);

  const currentTrack = currentIndex !== null ? playlist[currentIndex] : null;

  const dbDuration = currentTrack?.duration; // duration in seconds from DB scan
  const displayDuration = (!isFinite(duration) || duration === 0) && dbDuration
    ? dbDuration
    : duration;

  const handleSeek = React.useCallback((time: number) => {
    usePlayerStore.getState().seekTo(time);
  }, []);
  // A guest below Playback Control can't seek: the bar only shows where it is.
  const mayTransport = useGuestMay('transport');

  // A start in progress shows the normal bar (the play button spins); only
  // a start that failed after its retry replaces it.
  if (castPlaybackStatus === 'unconfirmed') {
    return <div className="progress-bar-container" role="status" aria-live="polite">
      Playback not confirmed
    </div>;
  }

  return (
    <div className={`progress-bar-container${mayTransport ? '' : ' seek-locked'}`}>
      <span className="progress-time">{formatTime(currentTime)}</span>
      {currentTrack?.url ? (
        <WaveformProgressBar
          trackId={currentTrack.id}
          duration={displayDuration}
          onSeek={handleSeek}
          dbDuration={dbDuration}
        />
      ) : (
        // Fallback plain bar if no URL
        <div
          className="progress-track"
          onClick={(e: React.MouseEvent<HTMLDivElement>) => {
            if (!displayDuration) return;
            const rect = e.currentTarget.getBoundingClientRect();
            handleSeek((e.clientX - rect.left) / rect.width * displayDuration);
          }}
        >
          <div className="progress-fill" style={{ width: `${displayDuration ? (currentTime / displayDuration) * 100 : 0}%` }} />
        </div>
      )}
      <span className="progress-time">{formatTime(displayDuration)}</span>
    </div>
  );
};

// Memoized: ProgressBar takes no props, so this prevents the parent
// (MobileNowPlaying / PlayerControls) re-rendering for unrelated reasons from
// reconciling this subtree. Its own currentTime subscription still updates it
// per tick, which is required to show elapsed time.
const ProgressBar = React.memo(ProgressBarImpl);

export default ProgressBar;
