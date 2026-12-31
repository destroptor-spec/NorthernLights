import { getNorsonaClientId } from '../api/norsonaApi';
import type { PlayerState } from '../store';
import { usePlayerStore } from '../store';
import { getPlaybackTimeSnapshot, noteLocalPlaybackSeek, setPlaybackCurrentTime, setPlaybackTimeState } from '../store/playbackTime';
import type { TrackInfo } from './fileSystem';
import type { NativeBridge, NativeEvent, NativePlayerSettings, NativePlayerState, NativeQueueEntry } from './nativeBridge';
import { readPlaybackContinuitySnapshot } from './playbackContinuity';
import type { LocalPlayer, PlaybackCallbacks, QueuePosition } from './PlaybackManager';

const TIME_UPDATE_MS = 250;
const ERROR_TOAST_MS = 6000;

/** A track from the API names its cover only in its address (`/artwork/<hash>`). */
const artHashOf = (track: TrackInfo) =>
  (track as { artHash?: string }).artHash ?? track.artUrl?.match(/\/artwork\/([0-9a-f]+)/)?.[1];

/** What the player gets of a track: no address, since those carry a token. */
export function toNativeEntry(track: TrackInfo): NativeQueueEntry {
  const { url: _url, rawUrl: _rawUrl, artUrl: _artUrl, fileHandle: _fileHandle, ...rest } = track;
  return {
    entryId: track.queueEntryId!,
    id: track.id,
    title: track.title || 'Unknown Title',
    artist: track.artist || (Array.isArray(track.artists) ? track.artists.join(', ') : track.artists) || 'Unknown Artist',
    album: track.album || '',
    artHash: artHashOf(track),
    format: track.format,
    lossless: track.lossless,
    bitrate: track.bitrate,
    track: rest,
  };
}

const settingsOf = (state: PlayerState): NativePlayerSettings => ({
  castDebugLogging: state.castDebugLogging,
  quality: state.streamingQuality,
  originalOnAuto: state.originalOnAuto,
  repeat: state.repeat,
  loudness: {
    enabled: state.loudnessNormEnabled,
    mode: state.loudnessMode,
    targetLufs: state.loudnessTargetLufs,
    preampDb: state.loudnessPreampDb,
  },
});

/**
 * PlaybackManager's stand-in inside Norsona's Android app. The Kotlin player
 * holds the whole queue and moves through it on its own, also while Android
 * has put this page to sleep or closed it. So this sends the queue and what
 * the listener does, and shows what the player says is happening.
 */
export class NativePlaybackManager implements LocalPlayer {
  readonly managesQueue = true;
  private callbacks: PlaybackCallbacks = {};
  private seq = 0;
  /** What the player holds, as last sent. */
  private sentIds = new Set<string>();
  private sentPlaylist: TrackInfo[] | null = null;
  private entryId: string | null = null;
  /** Null right after a play command: the next state tells it. */
  private turn: number | null = null;
  private ended = false;
  private casting = false;
  private following = false;
  private anchor = { positionMs: 0, at: 0, running: false };
  private durationMs = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastErrorAt = 0;

  constructor(private readonly bridge: NativeBridge) {
    bridge.listen((event) => this.onEvent(event));
    // Once the store exists: this is made while its module still loads.
    setTimeout(() => {
      let settings = '';
      const sync = (state: PlayerState) => {
        const next = JSON.stringify(settingsOf(state));
        if (next !== settings) {
          settings = next;
          bridge.send({ type: 'settings', settings: settingsOf(state) });
        }
        if (state.playlist !== this.sentPlaylist) this.sendQueue(state);
      };
      sync(usePlayerStore.getState());
      usePlayerStore.subscribe(sync);
      bridge.send({ type: 'hello', clientId: getNorsonaClientId() });
    }, 0);
  }

  // --- What the store asks for ---

  setCallbacks(callbacks: PlaybackCallbacks): void {
    this.callbacks = callbacks;
  }

  async playUrl(_hls: string, _raw: string, _title?: string, _artist?: string, _art?: string, _album?: string, _format?: string, queue?: QueuePosition): Promise<void> {
    if (!queue) return;
    this.play(queue.playlist, queue.index, 0);
  }

  private play(playlist: TrackInfo[], index: number, positionMs: number): void {
    const entries = this.unsent(playlist);
    this.sentPlaylist = playlist;
    this.entryId = playlist[index].queueEntryId!;
    this.turn = null;
    this.ended = false;
    this.durationMs = 0;
    this.setAnchor(positionMs, false);
    this.bridge.send({ type: 'play', seq: ++this.seq, order: playlist.map((track) => track.queueEntryId!), entries, index, positionMs });
  }

  /** The queue changed around the track that plays. */
  private sendQueue({ playlist }: PlayerState): void {
    // Without the current track in it, a play or stop command is on its way.
    if (!this.following && (!this.entryId || !playlist.some((track) => track.queueEntryId === this.entryId))) return;
    // An entry without an ID is about to get one (ensureQueueEntryIds).
    if (playlist.some((track) => !track.queueEntryId)) return;
    const entries = this.unsent(playlist);
    this.sentPlaylist = playlist;
    this.bridge.send({ type: 'queue', seq: ++this.seq, order: playlist.map((track) => track.queueEntryId!), entries });
  }

  private unsent(playlist: TrackInfo[]): NativeQueueEntry[] {
    const fresh = playlist.filter((track) => !this.sentIds.has(track.queueEntryId!));
    // The player keeps the entries of the queue it has, and forgets the rest.
    this.sentIds = new Set(playlist.map((track) => track.queueEntryId!));
    return fresh.map(toNativeEntry);
  }

  async resume(): Promise<void> {
    if (this.entryId) {
      this.bridge.send({ type: 'resume', seq: ++this.seq });
      return;
    }
    // The player holds nothing (Android closed it while paused): start it where the screen says.
    const { playlist, currentIndex } = usePlayerStore.getState();
    if (currentIndex !== null && playlist[currentIndex]?.queueEntryId) {
      this.play(playlist, currentIndex, Math.round(getPlaybackTimeSnapshot().currentTime * 1000));
    }
  }

  pause(): void {
    this.bridge.send({ type: 'pause', seq: ++this.seq });
  }

  stop(): void {
    this.forget();
    this.bridge.send({ type: 'stop', seq: ++this.seq });
    this.callbacks.onPlayStateChange?.('stopped');
  }

  haltForSignOut(): void {
    this.stop();
  }

  seek(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0) return;
    this.setAnchor(seconds * 1000, this.anchor.running);
    noteLocalPlaybackSeek(seconds);
    this.callbacks.onTimeUpdate?.(seconds);
    this.bridge.send({ type: 'seek', seq: ++this.seq, positionMs: Math.round(seconds * 1000) });
  }

  setVolume(level: number): void {
    this.bridge.send({ type: 'volume', level: Math.max(0, Math.min(1, level)) });
  }

  setSleepTimer(endsAt: number | null, fadeMs: number): void {
    this.bridge.send({ type: 'sleepTimer', endsAt, fadeMs });
  }

  getCurrentTime(): number {
    if (!this.entryId) return getPlaybackTimeSnapshot().currentTime;
    const { positionMs, at, running } = this.anchor;
    const now = positionMs + (running ? Math.max(0, Date.now() - at) : 0);
    return (this.durationMs ? Math.min(now, this.durationMs) : now) / 1000;
  }

  /** The last queue, paused where it was, when Android closed the player too. */
  async restoreFromContinuitySnapshot(): Promise<void> {
    const state = usePlayerStore.getState();
    const snapshot = readPlaybackContinuitySnapshot();
    if (this.entryId || state.playlist.length > 0 || !state.authToken || !snapshot) return;
    const index = snapshot.currentIndex;
    if (index === null || !snapshot.playlist[index]) return;
    state.restoreQueueSnapshot(state.hydrateTracks(snapshot.playlist as TrackInfo[]), index);
    setPlaybackTimeState({ currentTime: snapshot.currentTime, duration: snapshot.playlist[index].duration || 0 });
    usePlayerStore.setState({ playbackState: 'paused' });
  }

  // The player loads ahead, adjusts loudness, keeps the notification and
  // follows Android's output itself. Nothing here to do for these.
  async prepareNextUrl(): Promise<void> {}
  clearPreparedAudio(): void {}
  setLoudnessGainDb(): void {}
  ensureAudioContext(): void {}
  syncMediaSessionFromTrack(): void {}
  persistContinuitySnapshot(): void {}
  async playFile(): Promise<void> { throw new Error('Files on the phone can’t be played here.'); }

  // --- What the player says ---

  private onEvent(event: NativeEvent): void {
    switch (event.type) {
      case 'welcome': this.onWelcome(event); break;
      case 'castState': {
        const connected = event.state === 'CONNECTED';
        if (connected !== this.casting) this.turn = null;
        if (connected && !this.casting) {
          // A restored or followed queue can be on screen before Kotlin has played anything.
          const { playlist, currentIndex } = usePlayerStore.getState();
          if (currentIndex !== null && playlist[currentIndex]) {
            this.sentIds = new Set(playlist.map((track) => track.queueEntryId!));
            this.sentPlaylist = playlist;
            this.entryId = playlist[currentIndex].queueEntryId!;
          }
        }
        this.casting = connected;
        this.following = event.following;
        break;
      }
      case 'castVolume': this.callbacks.onVolumeChange?.(event.level); break;
      case 'state': this.onState(event.state); break;
      case 'error': this.onError(event.title); break;
      case 'sleepTimerEnded': this.callbacks.onSleepTimerEnded?.(); break;
    }
  }

  /** The page opened while the player already has a queue: show that, change nothing. */
  private onWelcome({ order, entries, state, sleepEndsAt }: Extract<NativeEvent, { type: 'welcome' }>): void {
    // Something was played here before the answer came: that goes first.
    if (this.seq > 0 || !state.entryId) return;
    const adopt = () => {
      const store = usePlayerStore.getState();
      const byId = new Map(entries.map((entry) => [entry.entryId, entry]));
      const playlist = store.hydrateTracks(order.flatMap((entryId) => {
        const entry = byId.get(entryId);
        return entry ? [{ ...(entry.track as unknown as TrackInfo), queueEntryId: entryId }] : [];
      }));
      const currentIndex = playlist.findIndex((track) => track.queueEntryId === state.entryId);
      if (currentIndex < 0) return;
      this.sentIds = new Set(order);
      this.sentPlaylist = playlist;
      this.entryId = state.entryId;
      this.turn = state.turn;
      // Ended while no page was there: shown as paused at its end.
      this.ended = state.phase === 'ended';
      setPlaybackTimeState({ currentTime: state.positionMs / 1000, duration: playlist[currentIndex].duration || 0 });
      usePlayerStore.setState({ playlist, currentIndex, sleepTimerEndsAt: sleepEndsAt, _scrobbleStartAt: Date.now(), _scrobbleEligible: false });
      this.onState(state);
      void usePlayerStore.getState().ensureInfinityQueue();
    };
    // The queue belongs to whoever is signed in; their session is read from storage first.
    if (usePlayerStore.getState().authToken) { adopt(); return; }
    const stop = usePlayerStore.subscribe((store) => {
      if (!store.authToken) return;
      stop();
      if (this.seq === 0) adopt();
    });
  }

  private onState(state: NativePlayerState): void {
    if (state.seq < this.seq) return; // said before the last command arrived
    if (!state.entryId) {
      // Android closed the player while it was paused. The screen keeps its place.
      if (this.entryId) {
        this.forget();
        this.callbacks.onPlayStateChange?.('paused');
        this.callbacks.onBufferingChange?.(false);
      }
      return;
    }
    if (!this.entryId && (!this.casting || !this.sentIds.has(state.entryId))) return;

    const moved = state.entryId !== this.entryId;
    const restarted = !moved && this.turn !== null && state.turn !== this.turn;
    this.turn = state.turn;
    if (moved || restarted) {
      const index = usePlayerStore.getState().playlist.findIndex((track) => track.queueEntryId === state.entryId);
      this.entryId = state.entryId;
      this.ended = false;
      if (index >= 0) this.callbacks.onTrackChange?.(index, { restarted, skipped: state.skipped });
    }

    this.durationMs = state.durationMs;
    this.setAnchor(state.positionMs, state.phase === 'playing' && !state.buffering, state.at);
    if (state.durationMs > 0) this.callbacks.onDuration?.(state.durationMs / 1000);
    // Also counts the play while the page is hidden, where timers barely run.
    this.callbacks.onTimeUpdate?.(this.getCurrentTime());

    if (state.phase === 'ended') {
      if (this.ended) return;
      this.ended = true;
      this.callbacks.onPlayStateChange?.('stopped');
      this.callbacks.onEnded?.();
      return;
    }
    this.callbacks.onBufferingChange?.(state.buffering);
    this.callbacks.onPlayStateChange?.(state.phase === 'playing' ? 'playing' : 'paused');
  }

  private onError(title: string): void {
    const now = Date.now();
    if (now - this.lastErrorAt < 4000) return;
    this.lastErrorAt = now;
    const store = usePlayerStore.getState();
    store.addToast(`Couldn't play ${title}.`, 'error', {
      actionLabel: 'Skip',
      onAction: () => { void usePlayerStore.getState().nextTrack(); },
      duration: ERROR_TOAST_MS,
    });
  }

  private forget(): void {
    this.entryId = null;
    this.turn = null;
    this.ended = false;
    this.sentIds.clear();
    this.sentPlaylist = null;
    this.setAnchor(0, false);
  }

  /** Between the player's reports, the position is counted on here. */
  private setAnchor(positionMs: number, running: boolean, at = Date.now()): void {
    this.anchor = { positionMs, at, running };
    if (running && !this.ticker) {
      this.ticker = setInterval(() => {
        if (this.callbacks.onTimeUpdate) this.callbacks.onTimeUpdate(this.getCurrentTime());
        else setPlaybackCurrentTime(this.getCurrentTime());
      }, TIME_UPDATE_MS);
    } else if (!running && this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }
}
