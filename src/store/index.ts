import { loadCatalogSnapshot } from '../utils/catalogSnapshot';
import { clearHubSnapshot } from '../utils/hubSnapshot';
import { clearSeen, readSeen, rememberSeen } from '../utils/lastSeen';
import type { AiToolCatalog, AiToolSelection } from '../../shared/aiTools';
import type { AiSettingsView } from '../../shared/aiProviders';
import { resolveLoggingPreferences } from '../utils/loggingPreferences';
import { normalizeHubPlaylistCount } from '../../shared/hubPlaylists';
import { DEFAULT_LOG_LEVEL, isLogLevel, type LogLevel, type ServerLoggingSetting } from '../../shared/logging';
import { create, StateCreator } from 'zustand';
import { persist, PersistOptions } from 'zustand/middleware';
import { changedStorage, forSameList } from '../utils/changedStorage';
import { buildTrackUrls } from '../utils/trackUrls';
import type { TrackInfo } from '../utils/fileSystem';
import { ARTIST_DEFAULT_FILTER_STATE, ALBUM_DEFAULT_FILTER_STATE } from '../utils/filterState';
import { extractMetadata } from '../utils/fileSystem';
import { browserPlayer, playbackManager, PlaybackState } from '../utils/PlaybackManager';
import { castManager } from '../utils/CastManager';
import { cloneTrackForQueue, ensureQueueEntryIds, hasNextTrack, rekeyLegacyQueueEntryIds } from '../utils/queue';
import { addToQueueIndex, queuedAfterMove } from '../utils/queueSections';
import { bringUpNext, insertShuffled, reshuffleForRepeat, shuffleFromStart, shuffleUpcoming, unshuffleUpcoming } from '../utils/shuffleQueue';
import { storedSignInLacksUrlTokens } from '../utils/urlTokens';
import { preloadManager } from '../utils/PreloadManager';
import { setPlaybackDebugLogging } from '../utils/playbackDebug';
import { savePlaybackContinuitySnapshot } from '../utils/playbackContinuity';
import { audioOutputManager, type AudioOutputDevice, type AudioOutputPermission } from '../utils/AudioOutputManager';
import {
  getPlaybackTimeSnapshot,
  setPlaybackCurrentTime,
  setPlaybackDuration,
  setPlaybackTimeState,
} from './playbackTime';

import { clearExternalCache } from '../utils/externalImagery';
import { readSessionAuth, writeSessionAuth, clearSessionAuth } from '../utils/sessionAuth';
import { sessionMirror } from '../utils/SessionMirror';
import { requestPlaybackTransfer } from '../api/playbackSessions';
import type { ConnectedDevice } from '../../shared/api/v1';
import { followedPositionMs, selectRemoteVolumeTarget, type FollowedOutput } from '../utils/sessionFollow';
import { VolumeGate } from '../utils/volumeGate';
import { sendRemoteAction, startOnFollowingReceiver, type RemoteAction } from '../utils/sessionRemote';
import { sessionFollower } from '../utils/SessionFollower';
import { isPlaybackSyncEnabled, parsePlaybackSyncMode, type PlaybackSyncMode } from '../../shared/playbackSync';
import { computeLoudnessGainDb, type LoudnessData } from '../utils/loudness';
import { getCachedLoudness, fetchLoudness, invalidateLoudness, type TrackLoudnessEntry } from '../utils/loudnessCache';
import type { ToastType } from '../components/Toast';
import { useListenTogetherStore } from './listenTogether';
import { sessionTitle } from '../utils/listenTogetherText';
import { normaliseMetadataProviderPriority, popularTracksAvailable, type MetadataProviderPriority } from '../../shared/metadataProviders';
import { isLastFmPlan, lastFmProFeaturesOn, type LastFmPlan } from '../../shared/lastfmPlan';
import {
  norsonaApiAllPages,
  norsonaApiRequest,
  createUuid,
  fetchNextRecommendation,
  toArtworkSrc,
  toLegacyTrack,
  type AlbumSummary as ApiV1Album,
  type ArtistSummary as ApiV1Artist,
  type Genre as ApiV1Genre,
  type Playlist as ApiV1Playlist,
  type PlaylistSummary as ApiV1PlaylistSummary,
} from '../api/norsonaApi';

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
  duration?: number;
  actionLabel?: string;
  onAction?: () => void;
}

export type SetupStep = 'account' | 'analysis' | 'library';

export type StoreActionResult =
  | { success: true }
  | { success: false; error: string };

// Outcome of a credential submission (login/register). `code` mirrors the
// server's error code ('captcha_required' | 'captcha_failed' |
// 'captcha_unavailable') or is client-assigned ('rate_limited' | 'network');
// undefined means plain bad credentials.
export type AuthAttemptResult =
  | { success: true }
  | { success: false; error: string; code?: string };

export interface AddLibraryFolderOptions {
  scan?: boolean;
  /** The folder's name in Settings → Library (default: the path's last part). */
  name?: string;
}

// Re-entrancy guard: incremented on each playAtIndex call to discard stale callbacks
let playGeneration = 0;
// After a Cast session ends with playback left paused here, the track and
// position to start from on the next Play (local audio still holds whatever
// played before casting, so a plain resume would play the wrong thing).
/**
 * The server keeps Infinity for what this device plays (Phase 4): it is the
 * session's output (or casts to the receiver that is), with sync on.
 */
function serverKeepsInfinity(state: { syncPlaybackAcrossDevices: boolean }): boolean {
  return castManager.receiverFollowsSession() || (state.syncPlaybackAcrossDevices && sessionMirror.holdsOutput());
}

/**
 * The server counts plays, skips and scrobbles for what this device plays,
 * from the session output's reports (sessionListens.service), on the same
 * condition: this device would only count them twice, and could not count
 * what a receiver plays by itself.
 */
const serverCountsListens = serverKeepsInfinity;

// Android receives queue changes and playback intents through NativePlaybackManager exactly once.
const webSenderConnected = () => !playbackManager.managesQueue && castManager.isConnected();

/** This idle device shows another device's playback (SessionFollower). */
function isFollowingAnotherDevice(state: { sessionFollow: FollowedOutput | null; playbackState: string }): boolean {
  return !!state.sessionFollow && state.playbackState !== 'playing' && !castManager.isConnected();
}

/** Where the playlist lists are kept as last seen (utils/lastSeen). */
const PLAYLISTS_SEEN = '/playlists/summaries';
const DISCOVER_SEEN = '/playlists/discover/summaries';

/**
 * The player state as a reload restores it from local storage.
 *
 * Never `playing`: nothing plays on a fresh page. It used to be corrected to
 * `paused` only after the restore was published, so subscribers saw sync
 * "switch on while playing". The mirror then claimed the session's output,
 * and another device that was playing meanwhile was stopped (prod 2026-10-14:
 * reopening the phone PWA took playback back from the desktop).
 */
export function restorePersistedPlayerState<S extends object>(persisted: unknown, current: S): S {
  const saved = (persisted || {}) as Partial<PlayerState>;
  // Before the admin setting, the per-device flag itself was saved here;
  // it is now always derived from what the server says.
  const sync = playbackSyncFrom(saved.playbackSyncMode, saved.playbackSyncUserEnabled);
  return {
    ...current,
    ...saved,
    ...resolveLoggingPreferences(saved),
    ...sync,
    ...(saved.playbackState === 'playing' ? { playbackState: 'paused' as const } : {}),
  };
}

/** The three playback-sync fields, from what the server (or local storage) holds. */
function playbackSyncFrom(mode: unknown, userEnabled: unknown) {
  const playbackSyncMode = parsePlaybackSyncMode(mode);
  const playbackSyncUserEnabled = userEnabled === true;
  return {
    playbackSyncMode,
    playbackSyncUserEnabled,
    syncPlaybackAcrossDevices: isPlaybackSyncEnabled(playbackSyncMode, playbackSyncUserEnabled),
  };
}

async function postSettings(authHeaders: Record<string, string>, settings: Record<string, unknown>) {
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    body: JSON.stringify(settings),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not save the setting.');
  }
}

// The queue as it is saved, without the browser's file handles.
const keptQueue = forSameList((queue: TrackInfo[]) => queue.map(({ fileHandle: _fileHandle, ...track }) => track));

let pendingLocalStart: { index: number; positionSeconds: number } | null = null;
// The listener chose "on this device" in "Play where?": the next routed
// action runs here instead of asking again.
let takeOverConfirmed = false;
// A device that carried out a remote command reports within this time.
const REMOTE_COMMAND_CONFIRM_MS = 5_000;
/** A dragged volume goes to the controlled device at most this often (one request each). */
const REMOTE_VOLUME_INTERVAL_MS = 250;
// What the listener did when "Play where?" opened, both ways it can go.
let pendingPlayWhere: { remote: RemoteAction | null; local: () => Promise<void> } | null = null;

// Compute + apply the loudness-normalization gain for a track becoming current.
// Applies what's cached immediately (unity if disabled/unmeasured), then fetches
// loudness for this track + a short lookahead and re-applies. If the server
// hasn't measured the track yet, one delayed retry gives the background
// measurement time to land. All async work is generation-guarded so a skip
// abandons stale updates.
function applyLoudnessForTrack(get: () => PlayerState, track: TrackInfo, generation: number): void {
  if (playbackManager.managesQueue) return; // it measures and adjusts by itself
  const s = get();
  if (!s.loudnessNormEnabled) { playbackManager.setLoudnessGainDb(null); return; }
  const settings = { enabled: true, targetLufs: s.loudnessTargetLufs, preampDb: s.loudnessPreampDb };
  const mode = s.loudnessMode;
  const pick = (entry: TrackLoudnessEntry | undefined | null): LoudnessData | null => {
    if (!entry) return null;
    // Album mode falls back to per-track when the album value isn't ready yet.
    return mode === 'album' ? (entry.album ?? entry.track) : entry.track;
  };

  playbackManager.setLoudnessGainDb(computeLoudnessGainDb(pick(getCachedLoudness(track.id)), settings));

  if (getCachedLoudness(track.id) !== undefined) return; // already fetched

  const authHeaders = get().getAuthHeader();
  const ids = [track.id];
  const here = s.playlist.findIndex((t) => t.id === track.id);
  if (here >= 0) for (const t of s.playlist.slice(here + 1, here + 3)) if (t?.id) ids.push(t.id);

  void fetchLoudness(ids, authHeaders).then(() => {
    if (generation !== playGeneration) return;
    const chosen = pick(getCachedLoudness(track.id));
    playbackManager.setLoudnessGainDb(computeLoudnessGainDb(chosen, settings));
    if (chosen === null) {
      // Not measured yet — give the background pass a moment, then retry once.
      setTimeout(() => {
        if (generation !== playGeneration) return;
        invalidateLoudness(track.id);
        void fetchLoudness([track.id], authHeaders).then(() => {
          if (generation !== playGeneration) return;
          playbackManager.setLoudnessGainDb(computeLoudnessGainDb(pick(getCachedLoudness(track.id)), settings));
        });
      }, 4000);
    }
  });
}

const settingsFields = [
  'discoveryLevel', 'genreStrictness', 'artistAmnesiaLimit', 'playedThresholdPercent',
  'llmPlaylistDiversity', 'llmVetoMode', 'llmGenreCohesion', 'llmDiscoveryBias',
  'llmArtistSpread', 'llmRecoveryStrength', 'llmAdjacentReach', 'llmTracksPerPlaylist',
  'llmPlaylistCount', 'audioAnalysisCpu', 'scannerConcurrency', 'loudnessComputeMode',
  'hubGenerationSchedule', 'systemPlaylistConfig', 'openSubsonicEnabled', 'loudnessNormEnabled',
  'loudnessTargetLufs', 'loudnessPreampDb', 'loudnessMode', 'lastFmApiKey', 'lastFmSharedSecret',
  'lastFmScrobbleEnabled', 'listenBrainzScrobbleEnabled', 'subsonicProviderScrobbleEnabled', 'subsonicProviderLoveSyncEnabled',
  'geniusApiKey', 'musicBrainzEnabled', 'musicBrainzClientId', 'musicBrainzClientSecret',
  'musicBrainzRedirectUri', 'metadataProviderPriority', 'aiTools', 'theAudioDbApiKey', 'fanartTvApiKey',
  'autoFolderWalk', 'turnstileEnabled', 'turnstileSiteKey', 'turnstileSecretKey',
  'jambaseEnabled', 'jambaseMaxSubscriptionsPerUser', 'jambaseCacheTtlDays', 'jambaseMonthlyCap',
  'jambaseHardStop', 'youtubeEnabled', 'youtubeApiKey', 'youtubeCacheTtlDays',
  'youtubeDailyQuotaCap', 'youtubeHardStop', 'concertsEnabled', 'concertsLat',
  'concertsLng', 'concertsLocationLabel', 'concertsRadiusKm', 'concertsAutoAddEnabled',
] as const satisfies readonly (keyof PlayerState)[];
const settingsBaseline = (state: PlayerState) => ({
  token: state.authToken,
  values: Object.fromEntries(settingsFields.map(key => [key, JSON.stringify(state[key])])) as Record<string, string | undefined>,
});
let savedSettings: ReturnType<typeof settingsBaseline>;
let settingsSaveQueue: Promise<void> = Promise.resolve();
let settingsLoadGeneration = 0;
// Bumped when a settings save starts and again when it ends. A load whose GET
// overlapped a save may hold values from before it, so it reads again.
let settingsSaveCount = 0;

// In-flight dedup + cancellation for the library/playlist fetches. The init
// sequence and the 10s health poller both fire these unawaited; without dedup a
// second call (or a reconnect) duplicates the request, and without an
// AbortController an in-flight fetch can resolve after logout and overwrite
// state with another session's data. Mirrors the promise-cache in externalImagery.ts.
let inFlightLibraryFetch: Promise<void> | null = null;
let inFlightPlaylistsFetch: Promise<void> | null = null;
// Dedup the background full-track load: without this, every fetchLibraryFromServer
// caller (boot, health-reconnect, post-scan, StrictMode double-invoke) kicked off
// another /api/library/tracks fetch — each re-serializing ~26MB server-side and
// blocking the event loop, so interactive requests (album detail, art) piled up.
let inFlightTracksFetch: Promise<void> | null = null;
// The full track list is no longer loaded at boot. A couple of admin settings
// tools still need it; they call ensureFullLibraryLoaded(), guarded here so it
// loads at most once and only on demand.
let inFlightFullLibrary: Promise<void> | null = null;
let libraryFetchAbort: AbortController | null = null;
let playlistsFetchAbort: AbortController | null = null;

// Track changes per playlist, shown before the server has saved them: `latest`
// counts them, so a slow answer or a rollback never replaces a newer change;
// `pending` are the ones still being saved.
const playlistWrites = new Map<string, { latest: number; pending: number }>();
/** Playlists being read, so a tap right after the pointer's prefetch waits for that one. */
const playlistReads = new Map<string, Promise<Playlist & { tracks: TrackInfo[] }>>();

// Sleep timer: fade the audible volume to zero over the final SLEEP_FADE_MS, then
// pause and restore the volume for the next manual play. Timers live at module
// scope (not in the store) since they're imperative side-effects.
let sleepTimerTimeout: ReturnType<typeof setTimeout> | null = null;
let sleepFadeInterval: ReturnType<typeof setInterval> | null = null;
const SLEEP_FADE_MS = 20000;
function clearSleepTimers() {
  if (sleepTimerTimeout) { clearTimeout(sleepTimerTimeout); sleepTimerTimeout = null; }
  if (sleepFadeInterval) { clearInterval(sleepFadeInterval); sleepFadeInterval = null; }
}

function abortInFlightLibraryFetches() {
  libraryFetchAbort?.abort();
  playlistsFetchAbort?.abort();
  libraryFetchAbort = null;
  playlistsFetchAbort = null;
  inFlightLibraryFetch = null;
  inFlightPlaylistsFetch = null;
  inFlightTracksFetch = null;
  inFlightFullLibrary = null;
  playlistReads.clear();
}

function isAbortError(e: unknown): boolean {
  return !!e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError';
}

async function getResponseError(response: Response, fallback: string): Promise<string> {
  try {
    const data = await response.json();
    if (typeof data?.error === 'string' && data.error.trim()) return data.error;
  } catch {
    // Preserve the operation-specific fallback for non-JSON responses.
  }
  return fallback;
}

const hydrateServerTrack = (track: TrackInfo, token: string, quality: string): TrackInfo => ({
  ...track,
  ...buildTrackUrls(track.id, track.path, token, quality, (track as any).artHash, track.artUrl),
});

const dedupeTrackIds = (trackIds: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const trackId of trackIds) {
    if (!trackId || seen.has(trackId)) continue;
    seen.add(trackId);
    result.push(trackId);
  }

  return result;
};

const normalizeHubGenerationSchedule = (value: unknown): string => {
  const schedule = typeof value === 'string' ? value : '';
  return ['Manual Only', 'Hourly', 'Every 2 Hours', 'Every 4 Hours', 'Daily'].includes(schedule)
    ? schedule
    : 'Daily';
};

const defaultSystemPlaylistConfig = {
  upNext: true,
  vault: true,
  jumpBackIn: true,
  genreHeavyRotation: true,
  genreRediscovery: true,
  decadeMixes: true,
  decadeGenreMixes: true,
  // Personalized history-driven rails from the smart hub bundle, distinct from
  // the engine Discover playlists above. `uniquelyYours` gates the whole
  // on-repeat / repeat-rewind / daylist / artist-radio rail.
  smartJumpBackIn: true,
  uniquelyYours: true,
};

const normalizeSystemPlaylistConfig = (value: unknown): Record<string, boolean> => {
  const parsed = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return Object.fromEntries(
    Object.entries(defaultSystemPlaylistConfig).map(([key, defaultValue]) => [
      key,
      typeof parsed[key] === 'boolean' ? parsed[key] : defaultValue,
    ])
  );
};

const hydratePlaylistTracks = (
  trackIds: string[],
  library: TrackInfo[],
  existingTracks: TrackInfo[],
  authToken: string,
  streamingQuality: PlayerState['streamingQuality']
): TrackInfo[] => {
  const quality = streamingQuality;
  const libraryById = new Map(library.map((track) => [track.id, track]));
  const existingById = new Map(existingTracks.map((track) => [track.id, track]));

  return trackIds
    .map((trackId) => {
      const existingTrack = existingById.get(trackId);
      const libraryTrack = libraryById.get(trackId);
      return libraryTrack ? { ...existingTrack, ...libraryTrack, playlistAddedAt: existingTrack?.playlistAddedAt } : existingTrack;
    })
    .filter((track): track is TrackInfo => Boolean(track?.id && track?.path))
    .map((track) => ({
      ...track,
      ...buildTrackUrls(track.id, track.path, authToken, quality, (track as any).artHash, track.artUrl),
    }));
};

/** Where the current play queue was started from, for "playing from" navigation. */
export type QueueSourceKind = 'album' | 'playlist' | 'artist' | 'artist-top' | 'radio' | 'label';
export interface QueueSource {
  kind: QueueSourceKind;
  id: string;
  /** Its name (the album's or playlist's title, the artist), for "Next from: …" in the queue. */
  name?: string;
}

/** Minimal album identity for the Hub "jump back into browsing" fallback. */
export interface LastOpenedAlbum {
  id: string;
  title: string;
  artist?: string;
  artUrl?: string;
}

export interface Playlist {
  id: string;
  title: string;
  description: string | null;
  isLlmGenerated: boolean;
  isSystem?: boolean;
  generationSource?: 'manual' | 'hub' | 'custom' | 'system' | 'on-repeat' | 'repeat-rewind' | 'daylist' | 'artist-radio' | 'seasonal-rewind' | 'year-rewind' | 'wrapped';
  pinned?: boolean;
  createdAt?: number;
  /** Owner's user id (present on server-fetched playlists). */
  userId?: string | null;
  /** Owner's username, for the "Playlist by <owner>" byline on discovered playlists. */
  ownerUsername?: string | null;
  /** Owner has hidden this playlist from cross-user discovery. */
  isPrivate?: boolean;
  /** True when the current user owns this playlist (server-computed on single fetch). */
  isOwner?: boolean;
  /** From the list (GET /playlists/summaries); read them through utils/playlistTracks. */
  trackCount?: number;
  coverUrls?: string[];
  /**
   * Undefined until loaded: the list comes without tracks. Get them with
   * `loadPlaylistTracks`, and never save a track list built from `?? []`.
   */
  tracks?: TrackInfo[];
  /** The list was read again since `tracks` were loaded: fine to show, read again before use. */
  tracksStale?: boolean;
}

const mapApiV1Artist = (artist: ApiV1Artist): ArtistInfo => ({
  id: artist.id,
  name: artist.name,
  image_url: artist.imageUrl || undefined,
  artwork_url: artist.artworkUrl || undefined,
  genres: JSON.stringify(artist.genres),
  artist_type: artist.artistType || undefined,
  area: artist.area || undefined,
  lifespan_begin: artist.lifeSpanBegin || undefined,
  in_library: artist.inLibrary,
  credit_roles: artist.creditRoles,
});

const mapApiV1Album = (album: ApiV1Album): AlbumInfo => ({
  id: album.id,
  title: album.title,
  artist_name: album.artistName,
  image_url: album.imageUrl?.startsWith('/api/v1/artwork/') ? undefined : album.imageUrl || undefined,
  art_hash: album.artworkId,
  release_year: album.year,
  is_compilation: album.compilation,
  derived_year: album.year,
  derived_genres: album.genres.join(','),
  derived_release_type: album.releaseType,
  track_count: album.trackCount,
  created_at: album.addedAt || undefined,
});

const mapApiV1Genre = (genre: ApiV1Genre): EntityInfo => ({
  id: genre.id,
  name: genre.name,
});

/**
 * Report a play, skip or "now playing" through API v1 — the same path any
 * other client uses, so plays are counted once, however they are recorded.
 * The server also scrobbles `nowPlaying` and `played` to the user's connected
 * providers, so this device never talks to Last.fm or ListenBrainz itself.
 *
 * Each report carries a fresh eventId; the server ignores a repeat of the same
 * id, which makes a retried request safe. No `occurredAt`: the server stamps
 * receipt time, as the legacy route did, so a skewed client clock cannot
 * misplace plays in history or Wrapped. `positionMs` on a play lets the server
 * date the scrobble from when the listen started. Fire-and-forget: telemetry
 * must never disturb playback.
 */
function reportPlayback(authHeaders: Record<string, string>, trackId: string, kind: 'nowPlaying' | 'played' | 'skipped', positionMs?: number): void {
  norsonaApiRequest('/playback/reports', authHeaders, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventId: createUuid(), trackId, kind, ...(positionMs !== undefined ? { positionMs } : {}) }),
  }).catch((error: unknown) => console.warn(`Playback ${kind} report failed:`, error));
}

const mapPlaylistFields = (playlist: ApiV1PlaylistSummary | ApiV1Playlist) => ({
  id: playlist.id,
  title: playlist.title,
  description: playlist.description,
  isLlmGenerated: playlist.isGenerated,
  isSystem: playlist.isSystem,
  generationSource: playlist.generationSource,
  pinned: playlist.pinned,
  createdAt: playlist.createdAt ? new Date(playlist.createdAt).getTime() : undefined,
  ownerUsername: playlist.ownerUsername,
  isPrivate: playlist.private,
  isOwner: playlist.isOwner,
});

const mapApiV1Playlist = (
  playlist: ApiV1Playlist,
  mediaToken: string,
  quality: PlayerState['streamingQuality'],
): Playlist & { tracks: TrackInfo[] } => ({
  ...mapPlaylistFields(playlist),
  tracks: playlist.tracks.map(entry => ({
    ...toLegacyTrack(entry.track, mediaToken, quality),
    playlistAddedAt: entry.addedAt ? new Date(entry.addedAt).getTime() : undefined,
  })),
});

/** The list as read now, keeping tracks already loaded: shown until they are read again. */
const mapApiV1PlaylistSummaries = (summaries: ApiV1PlaylistSummary[], mediaToken: string, known: Playlist[]): Playlist[] => {
  const knownById = new Map(known.map((playlist) => [playlist.id, playlist]));
  return summaries.map((summary) => {
    const before = knownById.get(summary.id);
    // A change being saved is newer than this list.
    const saving = playlistWrites.get(summary.id)?.pending;
    return {
      ...mapPlaylistFields(summary),
      trackCount: summary.trackCount,
      coverUrls: summary.coverUrls.map((url) => toArtworkSrc(url, mediaToken)),
      ...(before?.tracks ? { tracks: before.tracks, tracksStale: saving ? before.tracksStale : true } : {}),
    };
  });
};

const withPlaylist = (playlists: Playlist[], populated: Playlist): Playlist[] =>
  playlists.some((playlist) => playlist.id === populated.id)
    ? playlists.map((playlist) => playlist.id === populated.id ? populated : playlist)
    : [populated, ...playlists];

export interface EntityInfo {
  id: string;
  name?: string;
  title?: string;
  artist_name?: string;
}

export interface ArtistInfo extends EntityInfo {
  artist_type?: string;
  area?: string;
  genres?: string;
  community_tags?: string;
  image_url?: string;
  artwork_url?: string;
  listeners?: string;
  lifespan_begin?: string;
  lifespan_end?: string;
  disambiguation?: string;
  mbid?: string;
  bio?: string;
  links?: string;
  members?: string;
  created_at?: string;
  rolesInLibrary?: Array<{ role: string; credits: number }>;
  /** Has music of their own in the library (artist list only; absent = yes). */
  in_library?: boolean;
  /** Roles credited for in the library, as slugs (artist list only). */
  credit_roles?: string[];
}

export interface TrackCredit {
  artistId: string;
  artistName: string;
  role: string;
  position?: number;
  detail?: string;
  source?: string;
}

export interface AlbumInfo extends EntityInfo {
  image_url?: string;
  // Representative cover hash from getAllAlbums; used to build a local
  // /api/art?hash= URL so grids/tiles show embedded art without the track list.
  art_hash?: string | null;
  mbid?: string;
  description?: string;
  tags?: string;
  listeners?: string;
  playcount?: string;
  created_at?: string;
  release_group_id?: string;
  mb_release_group_id?: string;
  edition_label?: string | null;
  normalized_title?: string;
  release_year?: number | null;
  is_compilation?: boolean;
  manual_group_override?: boolean;
  derived_year?: number | null;
  derived_genres?: string | null;
  derived_release_type?: string | null;
  track_count?: number | null;
}

export interface AlbumEditionsResponse {
  canonical: AlbumInfo & { track_count?: number };
  editions: Array<AlbumInfo & { track_count?: number }>;
}

export type SortOption = 'name' | 'recentlyAdded' | 'year';

export interface FacetSelection {
  [facetKey: string]: string[];
}

export interface QueryCondition {
  metadataType: string;
  operator: string;
  value: string;
}

export interface QueryGroup {
  id: string;
  conditions: QueryCondition[];
}

export type SortDirection = 'asc' | 'desc';

export interface FilterState {
  facets: FacetSelection;
  sort: SortOption;
  sortDirection: SortDirection;
  queryGroups: QueryGroup[] | null;
  queryResultIds: string[] | null;
}

export type PlaybackLoadPath = 'none' | 'cast' | 'direct' | 'prepared-hls' | 'prepared-direct' | 'fallback-hls' | 'lossless-passthrough';
export type PlaybackPrepareStatus = 'idle' | 'preparing' | 'ready' | 'failed';
export type PlaybackRecoveryPath = 'none' | 'normal-hls-after-prepare-failure' | 'normal-hls-after-promotion-failure' | 'fixed-quality-after-adaptive-failure';
export type PrebufferPolicy = 'off' | 'conservative' | 'aggressive';
export type AdaptiveFallbackState = 'none' | 'fixed-64k' | 'fixed-128k';
const getPrewarmAheadCount = (policy: PrebufferPolicy): 1 | 2 => policy === 'aggressive' ? 2 : 1;
export type LlmVetoMode = 'hard' | 'adaptive';
export type QueueMutationOptions = {
  notify?: boolean;
  undo?: boolean;
  message?: string;
  /** Infinity's picks: last in the queue, and not counted as queued by hand. */
  atEnd?: boolean;
};
export type NextTrackOptions = {
  notifyUpNext?: boolean;
};

export interface PlaybackTelemetry {
  lastUpdatedAt: number | null;
  loadPath: PlaybackLoadPath;
  preparedAudioUsed: boolean;
  fallbackHlsLoadUsed: boolean;
  lastTransitionLatencyMs: number | null;
  lastAudibleAt: number | null;
  currentTrackTitle: string | null;
  currentTrackArtist: string | null;
  preparedTrackTitle: string | null;
  preparedTrackArtist: string | null;
  prepareStatus: PlaybackPrepareStatus;
  prepareStartedAt: number | null;
  prepareReadyAt: number | null;
  prepareError: string | null;
  lastFallbackReason: string | null;
  recoveredFromPrepareFailure: boolean;
  recoveryPath: PlaybackRecoveryPath;
  recoveryError: string | null;
  prebufferPolicy: PrebufferPolicy;
  prebufferSkippedReason: string | null;
  adaptiveActiveBitrateKbps: number | null;
  adaptiveBandwidthEstimateKbps: number | null;
  adaptiveLevelCount: number;
  adaptiveSwitchCount: number;
  adaptiveFallbackState: AdaptiveFallbackState;
  adaptiveNativePlayback: boolean;
}

export interface PlayerState {
  // Library State
  library: TrackInfo[];
  libraryFolders: string[];
  /** Names the admin gave mapped folders, by path (a folder without one shows its own name). */
  libraryFolderNames: Record<string, string>;
  isLibraryLoading: boolean;
  /**
   * Optimistic loved-state overrides keyed by track id. Tracks rendered from
   * per-entity/search fetches live in component state (not the store), so
   * toggleTrackLove can't mutate them directly — this overlay lets those views
   * reflect a toggle immediately, and decouples loved-state from `library`.
   */
  lovedOverlay: Record<string, boolean>;
  // Non-null when the last library/playlist fetch failed (network error or
  // non-OK status). Lets the UI distinguish "genuinely empty" from "load failed"
  // and offer a Retry instead of a blank screen.
  libraryError: string | null;
  playlists: Playlist[];
  isPlaylistsLoading: boolean;
  playlistsError: string | null;
  /** Manual playlists owned by other users, surfaced in the discovery rail. */
  discoverPlaylists: Playlist[];

  // Entity State (for navigation)
  artists: ArtistInfo[];
  albums: AlbumInfo[];
  genres: EntityInfo[];

  // Filter State (per view)
  artistFilters: FilterState;
  albumFilters: FilterState;
  setArtistFilters: (filters: FilterState) => void;
  setAlbumFilters: (filters: FilterState) => void;
  clearArtistFilters: () => void;
  clearAlbumFilters: () => void;
  setArtistQueryResultIds: (ids: string[] | null) => void;
  setAlbumQueryResultIds: (ids: string[] | null) => void;

  // Playlist State (Current Play Queue)
  playlist: TrackInfo[];
  // Which collection the current queue was started from (for "playing from"
  // navigation). null for ad-hoc/search queues or queues predating this field.
  queueSource: QueueSource | null;
  // Resume-freshness preference: days of inactivity after which "resume where
  // you left off" stops offering the stale queue. 0 = Always (never expire).
  resumeStalenessDays: number;
  // Timestamp of the last real playback activity (track start), for the gate above.
  lastPlaybackActivityAt: number | null;
  // Most recently opened album, surfaced on the Hub as a "jump back into
  // browsing" fallback when there's no fresh resumable queue.
  lastOpenedAlbum: LastOpenedAlbum | null;
  setLastOpenedAlbum: (album: LastOpenedAlbum | null) => void;

  // Scanning State
  isScanning: boolean;
  scanPhase: 'idle' | 'walk' | 'metadata' | 'analysis' | 'loudness';
  scannedFiles: number;
  totalFiles: number;
  activeWorkers: number;
  activeFiles: string[];
  scanningFile: string | null; // legacy fallback

  // Setup State
  needsSetup: boolean | null;
  setupAdminCreated: boolean | null;
  setupOnboardingCompleted: boolean | null;
  setupStep: SetupStep | null;
  setupStatusError: string | null;
  /** A fresh server wants the one-time setup code from its log (not from this machine itself). */
  setupCodeRequired: boolean;
  checkSetupStatus: () => Promise<void>;
  createSetupAdmin: (username: string, password: string, setupCode?: string) => Promise<StoreActionResult>;
  updateSetupProgress: (nextStep: Exclude<SetupStep, 'account'>) => Promise<StoreActionResult>;
  finalizeSetup: () => Promise<StoreActionResult>;

  // Playback State (Transient)
  currentIndex: number | null;
  playbackState: PlaybackState;
  isBuffering: boolean;
  castConnected: boolean;
  /** 'starting' only holds the play button's spinner; 'unconfirmed' is shown. */
  castPlaybackStatus: 'starting' | 'unconfirmed' | null;
  audioOutputSupported: boolean;
  audioOutputPickerSupported: boolean;
  audioOutputDevices: AudioOutputDevice[];
  audioOutputDeviceId: string;
  audioOutputDeviceLabel: string;
  audioOutputActive: boolean;
  audioOutputSelecting: boolean;
  audioOutputError: string | null;
  audioOutputPermission: AudioOutputPermission;
  audioOutputRequestingAccess: boolean;
  playbackTelemetry: PlaybackTelemetry;

  // Settings State (Persisted)
  volume: number;
  shuffle: boolean;
  repeat: "none" | "one" | "all";
  theme: 'light' | 'dark' | 'system';
  // Effective theme after resolving 'system' against the OS preference.
  // Not persisted; consumers that branch on dark/light should read this.
  resolvedTheme: 'light' | 'dark';
  reducedMotion: boolean;
  mobileVideoBackgrounds: boolean;
  lastFmApiKey: string;
  lastFmSharedSecret: string;
  lastFmScrobbleEnabled: boolean;
  lastFmConnected: boolean;
  lastFmUsername: string;
  listenBrainzScrobbleEnabled: boolean;
  listenBrainzConnected: boolean;
  listenBrainzUsername: string;
  subsonicProviderScrobbleEnabled: boolean;
  /** Mirror OpenSubsonic stars to Last.fm and MusicBrainz. Defaults on. */
  subsonicProviderLoveSyncEnabled: boolean;
  geniusApiKey: string;
  musicBrainzEnabled: boolean;
  musicBrainzClientId: string;
  musicBrainzClientSecret: string;
  musicBrainzConnected: boolean;
  musicBrainzRedirectUri: string;
  /** Which providers to ask for each item, in order (admin, Settings → Metadata). */
  metadataProviderPriority: MetadataProviderPriority;
  /** TheAudioDB API key ("123" is its free key) and fanart.tv project / personal keys; admin only, not kept on the device. */
  theAudioDbApiKey: string;
  fanartTvApiKey: string;
  authToken: string | null; // Account JWT token
  mediaAccessToken: string | null; // Scoped token for HLS/art/Cast URLs
  sseAccessToken: string | null; // Scoped token for EventSource URLs
  // When false, auth tokens stay out of localStorage (session-only sign-in)
  // and the server issues short-lived tokens.
  rememberDevice: boolean;
  authExpired: boolean;
  authExpiredMessage: string | null;
  authExpiredUsername: string;
  streamingQuality: 'auto' | '64k' | '128k' | '160k' | '320k' | 'source';
  playbackDebugLogging: boolean;
  castDebugLogging: boolean;
  /**
   * "Sync playback across devices" (docs/playback_sessions.md). The admin sets
   * the mode (server setting); with `user` each listener decides with their own
   * `playbackSyncUserEnabled` (stored per user on the server, so every device
   * agrees). Both persist locally too so a reload applies them at once.
   */
  playbackSyncMode: PlaybackSyncMode;
  playbackSyncUserEnabled: boolean;
  /** Derived from the two above: sync runs for this user (SessionMirror, SessionFollower). */
  syncPlaybackAcrossDevices: boolean;
  /** Admin only. */
  savePlaybackSyncMode: (mode: PlaybackSyncMode) => Promise<void>;
  savePlaybackSyncUserEnabled: (enabled: boolean) => Promise<void>;
  /** Re-reads the two settings, e.g. after another device or an admin changed them. */
  refreshPlaybackSync: () => Promise<void>;
  /** Another device plays the user's session and this idle one follows it (SessionFollower). Not persisted. */
  sessionFollow: FollowedOutput | null;
  /**
   * The device this idle one sends its actions to (its output ID), chosen in
   * "Play where?". Remembered while that device plays; persisted.
   */
  remoteControlOutputId: string | null;
  /**
   * The volume the controlled device is being set to, until it reports it
   * (selectDisplayedVolume). Not persisted.
   */
  remoteVolumeIntent: number | null;
  /**
   * "Play where?" is open: an action here while another device plays.
   * `silent`: that device is not responding, so only "here" is offered.
   */
  playWherePrompt: { outputName: string; silent?: boolean } | null;
  prebufferPolicy: PrebufferPolicy;
  /** Android app: Auto may play the original file on good Wi-Fi that isn't metered. Per device. */
  originalOnAuto: boolean;

  // Current User State
  currentUser: { id: string; username: string; role: string } | null;

  // Last.fm scrobble tracking (internal, not persisted)
  _scrobbleStartAt: number | null;
  _scrobbleEligible: boolean;

  // Global Engine Settings
  discoveryLevel: number;
  genreStrictness: number;
  artistAmnesiaLimit: number;
  // Fraction of a track (percent, 1-100) that must be listened to before it is
  // marked as played — gates both the server play-count and scrobbling.
  playedThresholdPercent: number;
  llmPlaylistDiversity: number;
  llmVetoMode: LlmVetoMode;
  llmGenreCohesion: number;
  llmDiscoveryBias: number;
  llmArtistSpread: number;
  llmRecoveryStrength: number;
  llmAdjacentReach: number;
  llmTracksPerPlaylist: number;
  llmPlaylistCount: number;
  audioAnalysisCpu: string;
  scannerConcurrency: string;
  // Loudness computation strategy (system-wide): 'lazy' measures on play only,
  // 'full' backfills the library after a scan, 'both' does both.
  loudnessComputeMode: 'lazy' | 'full' | 'both';
  hubGenerationSchedule: string;
  systemPlaylistConfig: Record<string, boolean>;
  hlsLoggingEnabled: boolean;
  ffmpegLoggingEnabled: boolean;
  scannerLoggingEnabled: boolean;
  analyzerLoggingEnabled: boolean;
  loudnessLoggingEnabled: boolean;
  /** The server's log level (Settings → System → Logging): warn, info or debug. */
  logLevel: LogLevel;
  openSubsonicEnabled: boolean;
  // Loudness normalization (EBU R128). User-scoped so the server can gate
  // background measurement on the user's opt-in.
  loudnessNormEnabled: boolean;
  loudnessTargetLufs: number;
  loudnessPreampDb: number;
  loudnessMode: 'track' | 'album';
  /** Whether an AI provider is set up, so AI features can run (everyone). */
  aiConfigured: boolean;
  /** Settings → GenAI's view of the AI providers (admins; null until loaded). Never holds a key. */
  aiSettings: AiSettingsView | null;
  llmConnected: boolean; // Live connection status
  /** Whether the saved AI model takes tools, as the last full connection test found. Admins only. */
  llmToolSupport: 'supported' | 'unsupported' | 'untested';
  /** Tools each AI feature may use (admins; null until loaded) and what Settings shows about them. */
  aiTools: AiToolSelection | null;
  aiToolCatalog: AiToolCatalog | null;
  autoFolderWalk: boolean;

  // Sign-in captcha (Cloudflare Turnstile, system-level, admin)
  turnstileEnabled: boolean;
  turnstileSiteKey: string;
  turnstileSecretKey: string;

  // Concerts / Jambase (system-level, admin)
  /** Whether Last.fm's artist data (top tracks, bios…) is on: needs Last.fm Pro. */
  hasLastFmKey: boolean | null;
  /** Whether artist pages show "Popular in your library" (Last.fm with Pro, or ListenBrainz). */
  hasPopularTracks: boolean | null;
  /** The admin's Last.fm API key plan (shared/lastfmPlan.ts); null until settings load. */
  lastFmPlan: LastFmPlan | null;
  lastFmPlanCheckedAt: string | null;
  hasYouTubeKey: boolean;
  hasJamBaseKey: boolean;
  jambaseEnabled: boolean;
  jambaseMaxSubscriptionsPerUser: number;
  jambaseCacheTtlDays: number;
  jambaseMonthlyCap: number;
  jambaseHardStop: boolean;

  // YouTube music videos (system-level, admin)
  youtubeEnabled: boolean;
  youtubeApiKey: string;
  youtubeCacheTtlDays: number;
  youtubeDailyQuotaCap: number;
  youtubeHardStop: boolean;

  // Concerts (per-user)
  concertsEnabled: boolean;
  concertsLat: number | null;
  concertsLng: number | null;
  concertsLocationLabel: string;
  concertsRadiusKm: number;
  concertsAutoAddEnabled: boolean;

  isSidebarCollapsed: boolean;
  setIsSidebarCollapsed: (collapsed: boolean) => void;

  isSidebarOpen: boolean;
  setIsSidebarOpen: (open: boolean) => void;

  setSettings: (settings: Partial<PlayerState>) => void;
  loadSettings: () => Promise<void>;
  saveSettings: () => Promise<void>;
  setServerLogging: (key: ServerLoggingSetting, enabled: boolean) => Promise<void>;
  setServerLogLevel: (level: LogLevel) => Promise<void>;
  
  isInfinityMode: boolean;
  isFetchingInfinity: boolean;
  toggleInfinityMode: () => void;
  ensureInfinityQueue: () => Promise<void>;
  fetchNextInfinityTrack: (isPrefetch?: boolean) => Promise<void>;

  fetchLibraryFromServer: () => Promise<void>;
  /** On-demand full track list load (admin tools only); no-op once loaded. */
  ensureFullLibraryLoaded: () => Promise<void>;
  fetchPlaylistsFromServer: () => Promise<void>;
  loadPlaylistTracks: (playlistId: string) => Promise<TrackInfo[]>;
  fetchDiscoverPlaylists: () => Promise<void>;
  fetchPlaylistFromServer: (playlistId: string) => Promise<boolean>;
  createPlaylist: (title: string, description?: string) => Promise<Playlist | null>;
  deletePlaylist: (playlistId: string) => Promise<void>;
  togglePin: (playlistId: string, pinned: boolean) => Promise<void>;
  updatePlaylistMeta: (playlistId: string, updates: { title?: string; description?: string }) => Promise<void>;
  togglePlaylistPrivacy: (playlistId: string, isPrivate: boolean) => Promise<void>;
  replaceTracksInUserPlaylist: (playlistId: string, trackIds: string[]) => Promise<void>;
  addTracksToUserPlaylist: (playlistId: string, trackIds: string[]) => Promise<void>;
  setAuthToken: (token: string, mediaAccessToken?: string | null, sseAccessToken?: string | null) => void;
  clearAuthToken: () => void;
  expireAuthSession: (message?: string) => void;
  /** `newPassword` finishes a sign-in whose password an admin reset (code 'password_change_required'). */
  login: (username: string, password: string, rememberDevice?: boolean, turnstileToken?: string, newPassword?: string) => Promise<AuthAttemptResult>;
  register: (inviteToken: string, username: string, password: string, turnstileToken?: string) => Promise<AuthAttemptResult>;
  getAuthHeader: () => Record<string, string>;
  /** Build stream/art URLs onto server-fetched tracks using the current token + quality. */
  hydrateTracks: (tracks: TrackInfo[]) => TrackInfo[];
  addLibraryFolder: (folderPath: string, options?: AddLibraryFolderOptions) => Promise<StoreActionResult>;
  removeLibraryFolder: (folderName: string) => Promise<void>;
  /** Names a mapped folder; a blank name goes back to the folder's own name. */
  renameLibraryFolder: (folderPath: string, name: string) => Promise<StoreActionResult>;
  rescanLibrary: (specificFolder?: string) => Promise<void>;
  addTracksToLibrary: (newTracks: TrackInfo[]) => void;
  setIsScanning: (
    isScanning: boolean,
    phase?: 'idle' | 'walk' | 'metadata' | 'analysis' | 'loudness',
    scanned?: number,
    total?: number,
    workers?: number,
    activeFiles?: string[],
    fileName?: string | null
  ) => void;

  // Library Actions
  toggleTrackLove: (track: TrackInfo) => Promise<void>;

  // Play Queue Actions
  /**
   * Starts a new queue. With shuffle on, the start track plays first and the
   * rest is mixed behind it, unless `keepOrder` (a queue restored as it was).
   */
  setPlaylist: (tracks: TrackInfo[], startIndex?: number, source?: QueueSource | null, options?: { keepOrder?: boolean }) => Promise<void>;
  addTrackToPlaylist: (track: TrackInfo, options?: QueueMutationOptions) => void;
  /** Add to queue for several tracks (an album): behind the tracks queued by hand, in order, one toast. */
  addTracksToQueue: (tracks: TrackInfo[], options?: QueueMutationOptions) => void;
  playNext: (track: TrackInfo, options?: QueueMutationOptions) => void;
  removeFromPlaylist: (index: number) => void;
  moveInPlaylist: (fromIndex: number, toIndex: number) => void;
  clearPlaylist: () => void;
  restoreQueueSnapshot: (playlist: TrackInfo[], currentIndex: number | null) => void;

  // Global Track Context Menu
  /** `queueEntryId`: opened on that row of the play queue (offers Remove from queue). */
  contextMenu: { track: TrackInfo; x: number; y: number; playlistId?: string; playlistTrackIndex?: number; queueEntryId?: string } | null;
  openContextMenu: (track: TrackInfo, x: number, y: number, playlistId?: string, playlistTrackIndex?: number, queueEntryId?: string) => void;
  closeContextMenu: () => void;

  // Playback Actions
  playAtIndex: (index: number) => Promise<void>;
  pause: () => void;
  resume: () => Promise<void>;
  /** Cast session ended: show the Cast device's track and position here, and play it if `play`. */
  continueLocallyAfterCast: (index: number, positionSeconds: number, play: boolean) => Promise<void>;
  /**
   * Following another device: take over the session's queue (`tracks`, or
   * null when it already matches) and current track, paused, so Play here
   * continues from `positionSeconds`.
   */
  adoptSessionQueue: (tracks: TrackInfo[] | null, index: number, positionSeconds: number) => void;
  /**
   * The session's repeat, shuffle and Infinity, set on another device (a
   * remote one, or a guest's): shown here, and on the device that plays,
   * played by. A Cast device gets the repeat mode; only the device that
   * plays tops Infinity up.
   */
  adoptSessionSettings: (settings: { repeat: 'none' | 'all' | 'one'; shuffle: boolean; infinity: boolean }, options?: { reorder?: boolean }) => void;
  /**
   * This device is the session's output (it plays, or casts): take in the
   * session's queue, which another device changed (Phase 3). What plays
   * keeps playing.
   */
  adoptSessionQueueAsOutput: (tracks: TrackInfo[], currentEntryId: string | null) => void;
  setSessionFollow: (follow: FollowedOutput | null) => void;
  /** Remote control "load": replace the queue with these tracks (entry IDs kept) and play `index`. */
  playSessionQueue: (tracks: TrackInfo[], index: number) => Promise<void>;
  /** "Play where?": on the playing device (`remote`), on this one (`here`), or dismissed (null). */
  resolvePlayWhere: (choice: 'remote' | 'here' | null) => Promise<void>;
  /** The device chip by "Playing on …": choose again where actions go. */
  openPlayWhere: () => void;
  /** The user's devices with Norsona open now, kept live from the event stream (Connect menu). */
  connectedDevices: ConnectedDevice[];
  setConnectedDevices: (devices: ConnectedDevice[]) => void;
  /** Connect → another device: it takes the session over and plays it from where it is. */
  transferPlaybackTo: (device: ConnectedDevice) => Promise<void>;
  /** Another device asked this one to take the session over. */
  playHereOnTransfer: () => Promise<void>;
  /** Settings to open at a tab and section (the Connect menu's output row). Not persisted. */
  settingsTarget: { tab: string; section?: string } | null;
  openSettingsAt: (tab: string, section?: string) => void;
  clearSettingsTarget: () => void;
  /** A queue row tapped here (routes to the playing device when chosen). */
  playQueueEntry: (index: number) => Promise<void>;
  /**
   * Plays a queue entry on this device. While shuffled, an upcoming entry first
   * moves up to play next, so the tracks mixed in before it stay upcoming.
   */
  jumpInQueue: (index: number) => Promise<void>;
  /** A seek from the progress bar here (routes like playQueueEntry). */
  seekTo: (seconds: number) => void;
  stop: () => void;
  nextTrack: (options?: NextTrackOptions) => Promise<void>;
  prevTrack: () => Promise<void>;
  setVolume: (v: number) => void;
  // Sleep timer (set from the user menu). sleepTimerEndsAt is the epoch-ms fire
  // time (null = inactive); transient (not persisted). One at a time:
  // startSleepTimer does nothing while one runs. startSleepTimer(0) cancels.
  sleepTimerEndsAt: number | null;
  startSleepTimer: (minutes: number) => void;
  cancelSleepTimer: () => void;
  /** In the Android app: where Android sends the sound now. Null in a browser. */
  nativeOutput: { name: string; kind: 'phone' | 'bluetooth' | 'other' } | null;
  selectAudioOutput: () => Promise<void>;
  setAudioOutputDevice: (deviceId: string) => Promise<void>;
  ensureAudioOutputAccess: () => Promise<void>;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setCastConnected: (connected: boolean) => void;
  setTheme: (theme: 'light' | 'dark' | 'system') => void;
  setReducedMotion: (enabled: boolean) => void;
  setMobileVideoBackgrounds: (enabled: boolean) => void;
  setLastFmApiKey: (key: string) => void;
  setLastFmPlan: (plan: LastFmPlan, checkedAt: string | null) => void;
  setLastFmSharedSecret: (secret: string) => void;
  setLastFmScrobbleEnabled: (enabled: boolean) => void;
  setLastFmConnected: (connected: boolean) => void;
  setLastFmUsername: (username: string) => void;
  setListenBrainzScrobbleEnabled: (enabled: boolean) => void;
  setListenBrainzConnected: (connected: boolean) => void;
  setListenBrainzUsername: (username: string) => void;
  setSubsonicProviderScrobbleEnabled: (enabled: boolean) => void;
  setSubsonicProviderLoveSyncEnabled: (enabled: boolean) => void;
  setGeniusApiKey: (key: string) => void;
  setMusicBrainzEnabled: (enabled: boolean) => void;
  setMusicBrainzClientId: (id: string) => void;
  setMusicBrainzClientSecret: (secret: string) => void;
  setMusicBrainzConnected: (connected: boolean) => void;
  setMusicBrainzRedirectUri: (uri: string) => void;
  setLlmConnected: (connected: boolean) => void;

  // Manager sync callbacks
  syncTimeUpdate: (time: number) => void;
  syncDuration: (duration: number) => void;
  syncPlaybackState: (state: PlaybackState) => void;
  recordPlaybackTelemetry: (telemetry: Partial<PlaybackTelemetry>) => void;

  // Engine session state
  sessionHistoryTrackIds: string[];
  recordPlay: (trackId: string, positionMs?: number) => void;
  recordSkip: (trackId: string) => void;

  // Toast state
  toasts: ToastItem[];
  addToast: (message: string, type: ToastType, options?: { actionLabel?: string; onAction?: () => void; duration?: number }) => void;
  removeToast: (id: number) => void;

  // PWA update state
  pendingUpdate: boolean;
  setPendingUpdate: (val: boolean) => void;

  // True when the browser blocked playback for lack of a user gesture
  // (autoplay policy). UI can show a "tap to play" affordance.
  autoplayBlocked: boolean;
  setAutoplayBlocked: (val: boolean) => void;
}

// Remove `PlayerPersist` hack as it was unnecessary and broke inference further

export const usePlayerStore = create<PlayerState>()(
  persist(
    (set, get) => {
      let infinityTopUp: Promise<void> | null = null;

      // For playback the server does not count from session reports (sync
      // off, or before this device's claim), this device reports "now
      // playing" when a track starts and the play the moment it counts, and
      // the server scrobbles both (POST /api/v1/playback/reports). It used to
      // wait for the track to end on its own, so nothing was scrobbled after
      // Next or while casting (2026-10-18).
      const sendNowPlaying = (track: TrackInfo) => {
        reportPlayback(get().getAuthHeader(), track.id, 'nowPlaying');
      };
      // Setup PlaybackManager callbacks to update store state
      playbackManager.setCallbacks({
        onTimeUpdate: (time) => {
          setPlaybackCurrentTime(time);
          persistContinuitySnapshot(false);
          // Mark the track as "played" once the user has listened to the
          // configured fraction of it (capped at 4 minutes, min track length
          // 30s). This single threshold gates BOTH the server play-count and
          // scrobble eligibility, so they stay in lockstep.
          const state = get();
          const { duration } = getPlaybackTimeSnapshot();
          if (!state._scrobbleEligible && state._scrobbleStartAt && duration > 30) {
            const pct = Math.min(Math.max(state.playedThresholdPercent || 50, 1), 100) / 100;
            const threshold = Math.min(duration * pct, 240); // 4 minutes = 240s cap
            if (time >= threshold) {
              set({ _scrobbleEligible: true });
              // Record the play and scrobble exactly once, at the moment the
              // threshold is crossed — unless the server counts this listen.
              const playedTrack = state.currentIndex !== null ? state.playlist[state.currentIndex] : null;
              if (playedTrack && !serverCountsListens(state)) {
                get().recordPlay(playedTrack.id, Math.round(time * 1000));
              }
            }
          }
        },
        onDuration: (duration) => {
          // Only accept the player-reported duration if it's valid AND at least
          // as large as what we currently have. This prevents the early HLS
          // loadedmetadata (~10s = one segment) from overwriting the DB duration
          // that was set in playAtIndex. Once hls.js parses the full VOD playlist,
          // durationchange fires with the real total and we accept it.
          if (isFinite(duration) && duration > 0) {
            const current = getPlaybackTimeSnapshot().duration;
            if (duration > current) {
              setPlaybackDuration(duration);
              persistContinuitySnapshot(true);
            }
          }
        },
        // A Cast device and the Android player repeat what they play every few
        // seconds. Only news is taken on: a phone that slept gets an hour of
        // repeats at once.
        onPlayStateChange: (state) => {
          if (get().playbackState === state) return;
          set({ playbackState: state });
          persistContinuitySnapshot(true);
        },
        onEnded: () => {
          // Played tracks were scrobbled when they crossed the threshold.
          set({ _scrobbleStartAt: null, _scrobbleEligible: false });

          // Auto-play next track based on repeat and shuffle rules
          const { repeat, nextTrack, stop, fetchNextInfinityTrack } = get();
          if (repeat === 'one') {
            // Let the audio element handle loop if we implemented it, or manually replay
            get().playAtIndex(get().currentIndex!);
          } else if (repeat === 'none') {
            // Stop at end of list
            const currentIdx = get().currentIndex!;
            if (currentIdx < get().playlist.length - 1) {
              void nextTrack({ notifyUpNext: true });
            } else if (get().isInfinityMode) {
              // Infinity Mode bounds reached! Fetch the next track natively
              fetchNextInfinityTrack(false);
            } else {
              stop();
            }
          } else {
            // repeat === 'all'
            void nextTrack({ notifyUpNext: true });
          }
        },
        onVolumeChange: (volume) => {
          // Sync volume from cast device → store (e.g., changed via Google Home)
          if (get().volume !== volume) set({ volume });
        },
        onMuteChange: (_muted) => {
          // When muted, show volume as 0; volume will restore via VOLUME_LEVEL_CHANGED
          if (_muted) {
            set({ volume: 0 });
          }
          // When unmuted, VOLUME_LEVEL_CHANGED fires with the restored value
        },
        onTrackChange: (index, how) => {
          // The receiver, or Norsona's Android player, moved through the queue itself — sync the UI
          const state = get();
          if ((index !== state.currentIndex || how?.restarted) && index >= 0 && index < state.playlist.length) {
            const left = state.currentIndex !== null ? state.playlist[state.currentIndex] : null;
            if (how?.skipped && left && !state._scrobbleEligible && !serverCountsListens(state)) state.recordSkip(left.id);
            setPlaybackTimeState({ currentTime: 0, duration: state.playlist[index].duration || 0 });
            set({
              currentIndex: index,
              sessionHistoryTrackIds: [...state.sessionHistoryTrackIds, state.playlist[index].id].slice(-50),
              _scrobbleStartAt: Date.now(),
              _scrobbleEligible: false,
            });
            persistContinuitySnapshot(true);
            if (!serverCountsListens(state)) sendNowPlaying(state.playlist[index]);
            // The receiver advanced its own queue, so playAtIndex — and the
            // Infinity top-up it performs — never ran. Without this the queue
            // drains to the last prefetched track and playback simply stops.
            // The end-of-queue fallback in onEnded cannot cover it either: that
            // needs idleReason FINISHED, which this receiver never reports.
            void get().ensureInfinityQueue();
          }
        },
        onBufferingChange: (isBuffering) => {
          if (get().isBuffering !== isBuffering) set({ isBuffering });
        },
        onSleepTimerEnded: () => {
          clearSleepTimers();
          set({ sleepTimerEndsAt: null });
          get().addToast('Sleep timer ended playback.', 'info');
        },
      });

      // Wire up CastManager state changes to the store
      setTimeout(() => {
        castManager.addStateChangeListener((castState) => {
          if (get().castConnected !== (castState === 'CONNECTED')) set({ castConnected: castState === 'CONNECTED' });
          const state = get();
          if (!playbackManager.managesQueue && state.prebufferPolicy !== 'off') {
            preloadManager.prewarmNext(state.playlist, state.currentIndex, state.streamingQuality, {
              castConnected: castState === 'CONNECTED',
              aheadCount: getPrewarmAheadCount(state.prebufferPolicy),
            });
          }
        });
      }, 0);

      setTimeout(() => {
        const persisted = get();
        const initialAudioOutput = audioOutputManager.initialize(
          persisted.audioOutputDeviceId,
          persisted.audioOutputDeviceLabel
        );
        set({
          audioOutputSupported: initialAudioOutput.supported,
          audioOutputPickerSupported: initialAudioOutput.pickerSupported,
          audioOutputDevices: initialAudioOutput.devices,
          audioOutputDeviceId: initialAudioOutput.deviceId,
          audioOutputDeviceLabel: initialAudioOutput.label,
          audioOutputActive: initialAudioOutput.active,
          audioOutputSelecting: initialAudioOutput.selecting,
          audioOutputError: initialAudioOutput.error,
          audioOutputPermission: initialAudioOutput.permission,
          audioOutputRequestingAccess: initialAudioOutput.requestingAccess,
        });

        audioOutputManager.subscribe((audioOutput) => {
          set({
            audioOutputSupported: audioOutput.supported,
            audioOutputPickerSupported: audioOutput.pickerSupported,
            audioOutputDevices: audioOutput.devices,
            audioOutputDeviceId: audioOutput.deviceId,
            audioOutputDeviceLabel: audioOutput.label,
            audioOutputActive: audioOutput.active,
            audioOutputSelecting: audioOutput.selecting,
            audioOutputError: audioOutput.error,
            audioOutputPermission: audioOutput.permission,
            audioOutputRequestingAccess: audioOutput.requestingAccess,
          });
        });
      }, 0);

      // Sends an action to the device that plays the session.
      const sendToPlayingDevice = async (action: RemoteAction, target: FollowedOutput) => {
        const result = await sendRemoteAction(action, target, {
          auth: get().getAuthHeader(),
          sessionRevision: () => sessionFollower.sessionRevision(),
        });
        castManager.logSyncEvent(result === 'sent' ? 'ok' : 'warn', 'sync-command-sent', `type=${action.type} to=${target.kind}:${target.name} result=${result}`);
        if (result === 'replaced' || result === 'unreachable') {
          // Asking "Play where?" again beats sending into the void.
          if (get().remoteControlOutputId === target.outputId) set({ remoteControlOutputId: null });
          get().addToast(result === 'replaced' ? `${target.name} isn't playing any more.` : `${target.name} isn't reachable.`, 'info');
          return;
        }
        if (result === 'failed') {
          get().addToast(`Couldn't reach ${target.name}.`, 'error');
          return;
        }
        // Connected but frozen (a phone asleep in the background): the
        // device reports right after acting, so silence means it did not.
        const sentAt = Date.now();
        setTimeout(() => {
          const follow = get().sessionFollow;
          if (!follow || follow.outputId !== target.outputId) return;
          if (sessionFollower.lastHeardFrom(target.outputId) >= sentAt) return;
          get().addToast(`${target.name} isn't responding.`, 'error');
        }, REMOTE_COMMAND_CONFIRM_MS);
      };

      // The volume slider on a device that controls another one (Andreas,
      // 2026-10-30: all the user's own devices; a guest from Playback Control).
      const remoteVolume = new VolumeGate(
        (level) => {
          const target = selectRemoteVolumeTarget(get());
          if (target) void sendToPlayingDevice({ type: 'setVolume', level }, target);
        },
        () => set({ remoteVolumeIntent: null }),
        { intervalMs: REMOTE_VOLUME_INTERVAL_MS },
      );

      // An action on an idle device while another device plays the session
      // (docs/playback_sessions.md, "Device choice and remote control"). It
      // goes to that device when the listener chose it, opens "Play where?"
      // when nothing is chosen yet, and runs here once they chose this device.
      // Returns true when the action was handled that way.
      const routeToPlayingDevice = (remote: RemoteAction, local: () => Promise<void>, options: { ask?: boolean } = {}) => {
        // Showing a shared session (Listen together, 6d): where it plays is
        // the owner's choice, so every action goes to the device that plays
        // it, and nothing ever plays here.
        if (useListenTogetherStore.getState().openedSessionId) {
          const { sessionFollow } = get();
          // Beyond the gig's level: nothing happens (its controls are disabled).
          const permissions = useListenTogetherStore.getState().shared?.permissions;
          if (permissions && !permissions.includes(remote.type === 'load' ? 'replace' : 'transport')) return true;
          if (sessionFollow && !sessionFollow.silent) {
            void sendToPlayingDevice(remote, sessionFollow);
          } else if (options.ask !== false) {
            const owner = useListenTogetherStore.getState().shared?.ownerName;
            get().addToast(sessionFollow
              ? `${sessionFollow.name} isn't responding.`
              : `Nothing is playing in ${owner ? sessionTitle(owner) : 'the session'}.`, 'info');
          }
          return true;
        }
        if (takeOverConfirmed) {
          takeOverConfirmed = false;
          return false;
        }
        const { sessionFollow, playbackState, remoteControlOutputId } = get();
        if (!sessionFollow || playbackState === 'playing' || castManager.isConnected()) return false;
        if (sessionFollow.silent) {
          // Nothing can reach it; still never start a second playback unasked.
          if (options.ask === false) return false;
          pendingPlayWhere = { remote: null, local };
          set({ playWherePrompt: { outputName: sessionFollow.name, silent: true } });
          return true;
        }
        if (remoteControlOutputId === sessionFollow.outputId) {
          void sendToPlayingDevice(remote, sessionFollow);
          return true;
        }
        if (options.ask === false) return false;
        pendingPlayWhere = { remote, local };
        set({ playWherePrompt: { outputName: sessionFollow.name } });
        return true;
      };

      // Casting to a receiver that plays the session itself (PR E): it starts
      // the track; this device only says which.
      const playOnFollowingReceiver = async (index: number) => {
        const track = get().playlist[index];
        if (!track?.queueEntryId) return;
        const device = castManager.getCastDeviceName() || 'the Cast device';
        set({ currentIndex: index, isBuffering: true });
        const result = await startOnFollowingReceiver(track.queueEntryId, {
          auth: get().getAuthHeader(),
          grant: sessionMirror.currentGrant(),
          flush: () => sessionMirror.flushNow(),
        });
        castManager.logSyncEvent(result === 'sent' ? 'ok' : 'warn', 'sync-command-sent', `type=load to=receiver:${device} result=${result}`);
        set({ isBuffering: false });
        if (result === 'unreachable') get().addToast(`${device} isn't reachable.`, 'error');
        else if (result !== 'sent') get().addToast(`Couldn't start this on ${device}.`, 'error');
      };

      const runHere = async (local: () => Promise<void>) => {
        takeOverConfirmed = true;
        try {
          await local();
        } finally {
          takeOverConfirmed = false;
        }
      };

      // Loads and plays the track a Cast session ended on, from where it was.
      const startPendingLocal = async () => {
        const pending = pendingLocalStart;
        if (!pending) return;
        pendingLocalStart = null;
        await get().playAtIndex(pending.index);
        if (castManager.isConnected() || get().currentIndex !== pending.index) return;
        if (pending.positionSeconds > 1) {
          playbackManager.seek(pending.positionSeconds);
          setPlaybackCurrentTime(pending.positionSeconds);
        }
      };

      // A track this user queues by hand carries their ID, as the playback session records it.
      const queuedByMe = (state: PlayerState): { queuedBy?: string } =>
        (state.currentUser?.id ? { queuedBy: state.currentUser.id } : {});

      /**
       * Shuffle switched on or off here: the upcoming tracks are mixed, or put
       * back in the order the display showed (utils/shuffleQueue). Goes to a
       * Cast device and the session like any queue edit (as Undo does).
       */
      const reorderForShuffle = (on: boolean) => {
        const { playlist, currentIndex } = get();
        if (playlist.length < 2) return;
        const reordered = on ? shuffleUpcoming(playlist, currentIndex) : unshuffleUpcoming(playlist, currentIndex);
        if (reordered.every((track, index) => track === playlist[index])) return;
        if (currentIndex === null) {
          set({ playlist: reordered });
          persistContinuitySnapshot(true);
          return;
        }
        get().restoreQueueSnapshot(reordered, currentIndex);
      };

      const prewarmNextFromState = (state: PlayerState, currentIndex: number | null = state.currentIndex) => {
        if (playbackManager.managesQueue) return; // it loads ahead by itself
        const nextIndex = currentIndex !== null ? currentIndex + 1 : null;
        const nextTrack = nextIndex !== null ? state.playlist[nextIndex] : null;
        const isActuallyCasting = castManager.isConnected();
        if (state.prebufferPolicy === 'off') {
          playbackManager.clearPreparedAudio();
          get().recordPlaybackTelemetry({
            prepareStatus: 'idle',
            preparedTrackTitle: null,
            preparedTrackArtist: null,
            prebufferPolicy: state.prebufferPolicy,
            prebufferSkippedReason: 'policy-off',
          });
          return;
        }
        preloadManager.prewarmNext(state.playlist, currentIndex, state.streamingQuality, {
          castConnected: isActuallyCasting,
          aheadCount: getPrewarmAheadCount(state.prebufferPolicy),
        });
        if (!isActuallyCasting && nextTrack?.url) {
          playbackManager.prepareNextUrl(
            nextTrack.url,
            nextTrack.rawUrl || '',
            nextTrack.title,
            nextTrack.artist || ((nextTrack.artists as string[])?.join(', ')),
            nextTrack.artUrl,
            nextTrack.album,
            nextTrack.format
          );
        }
      };

      /** One playlist with its tracks from the server, into the store. Throws when it can't be read. */
      const readPlaylist = (playlistId: string) => {
        const inFlight = playlistReads.get(playlistId);
        if (inFlight) return inFlight;
        const { authToken } = get();
        const writesBefore = playlistWrites.get(playlistId)?.latest ?? 0;
        const read = (async () => {
          const playlist = await norsonaApiRequest<ApiV1Playlist>(`/playlists/${encodeURIComponent(playlistId)}`, get().getAuthHeader());
          const { mediaAccessToken, streamingQuality } = get();
          const populated = mapApiV1Playlist(playlist, mediaAccessToken || '', streamingQuality);
          const writes = playlistWrites.get(playlistId);
          const changedMeanwhile = Boolean(writes?.pending) || (writes?.latest ?? 0) !== writesBefore;
          if (!changedMeanwhile && get().authToken === authToken) {
            set((state) => ({
              playlists: withPlaylist(state.playlists, populated),
              discoverPlaylists: state.discoverPlaylists.map((p) => p.id === playlistId ? populated : p),
            }));
          }
          return populated;
        })().finally(() => { if (playlistReads.get(playlistId) === read) playlistReads.delete(playlistId); });
        playlistReads.set(playlistId, read);
        return read;
      };

      /**
       * Signed out, or the login expired: nothing plays on without a
       * signed-in user. Stops local audio (the prepared next track and the
       * lock-screen controls too), ends this device's cast without handing it
       * back here, cancels the sleep timer and empties the queue. The queue
       * is the account's, not the device's: with "Sync playback across
       * devices" on, the server's playback session brings it back after
       * signing in (SessionFollower); with sync off it is gone.
       */
      const haltPlaybackForSignOut = (): Partial<PlayerState> => {
        if (get().sleepTimerEndsAt) get().cancelSleepTimer();
        if (castManager.isConnected()) castManager.stopCastingForSignOut();
        playbackManager.haltForSignOut();
        // Tell the playback session now, on this output's own credential:
        // paused at this track and position, which is where signing in again
        // picks it up. Clearing the user next lets the session go, and its
        // timed report with it (other devices would show this one playing
        // for a minute), so this report is the last.
        set({ playbackState: 'paused', isBuffering: false });
        sessionMirror.reportNow();
        pendingLocalStart = null;
        setPlaybackTimeState({ currentTime: 0, duration: 0 });
        // The caller sets this with the user cleared, in one change: the
        // session mirror lets go first and never sends the empty queue to
        // the server as this user's.
        return { playlist: [], currentIndex: null, queueSource: null, playbackState: 'stopped', isBuffering: false };
      };

      let lastContinuitySnapshotAt = 0;
      const persistContinuitySnapshot = (force = false) => {
        const now = Date.now();
        if (!force && now - lastContinuitySnapshotAt < 5000) return;
        lastContinuitySnapshotAt = now;
        const state = get();
        const { currentTime, duration } = getPlaybackTimeSnapshot();
        savePlaybackContinuitySnapshot({
          playlist: state.playlist,
          currentIndex: state.currentIndex,
          currentTime,
          duration,
          playbackState: state.playbackState,
          wasPlaying: state.playbackState === 'playing',
          repeat: state.repeat,
          shuffle: state.shuffle,
          streamingQuality: state.streamingQuality,
        });
      };

      return {
        // Initial State
        library: [] as TrackInfo[],
        libraryFolders: [] as string[],
        libraryFolderNames: {} as Record<string, string>,
        isLibraryLoading: false as boolean,
        lovedOverlay: {} as Record<string, boolean>,
        libraryError: null as string | null,
        playlists: [] as Playlist[],
        isPlaylistsLoading: false as boolean,
        playlistsError: null as string | null,
        discoverPlaylists: [] as Playlist[],
        artists: [] as ArtistInfo[],
        albums: [] as AlbumInfo[],
        genres: [] as EntityInfo[],
        artistFilters: { ...ARTIST_DEFAULT_FILTER_STATE } as FilterState,
        albumFilters: { ...ALBUM_DEFAULT_FILTER_STATE } as FilterState,
        setArtistFilters: (filters: FilterState) => { set({ artistFilters: filters }); },
        setAlbumFilters: (filters: FilterState) => { set({ albumFilters: filters }); },
        clearArtistFilters: () => { set({ artistFilters: { ...ARTIST_DEFAULT_FILTER_STATE } }); },
        clearAlbumFilters: () => { set({ albumFilters: { ...ALBUM_DEFAULT_FILTER_STATE } }); },
        setArtistQueryResultIds: (ids: string[] | null) => { set({ artistFilters: { ...get().artistFilters, queryResultIds: ids } }); },
        setAlbumQueryResultIds: (ids: string[] | null) => { set({ albumFilters: { ...get().albumFilters, queryResultIds: ids } }); },
        playlist: [] as TrackInfo[],
        queueSource: null as QueueSource | null,
        resumeStalenessDays: 0,
        lastPlaybackActivityAt: null as number | null,
        lastOpenedAlbum: null as LastOpenedAlbum | null,

        isScanning: false as boolean,
        scanPhase: 'idle' as 'idle' | 'walk' | 'metadata' | 'analysis' | 'loudness',
        scannedFiles: 0,
        totalFiles: 0,
        activeWorkers: 0,
        activeFiles: [] as string[],
        scanningFile: null as string | null,

        needsSetup: null as boolean | null,
        setupAdminCreated: null as boolean | null,
        setupOnboardingCompleted: null as boolean | null,
        setupStep: null as SetupStep | null,
        setupStatusError: null as string | null,
        setupCodeRequired: false as boolean,

        currentIndex: null as number | null,
        playbackState: 'stopped' as PlaybackState,
        isBuffering: false as boolean,
        castConnected: false as boolean,
        castPlaybackStatus: null,
        audioOutputSupported: false,
        audioOutputPickerSupported: false,
        audioOutputDevices: [{ deviceId: '', label: 'System default', isDefault: true }],
        audioOutputDeviceId: '',
        audioOutputDeviceLabel: '',
        audioOutputActive: false,
        audioOutputSelecting: false,
        audioOutputError: null,
        audioOutputPermission: 'unknown' as AudioOutputPermission,
        audioOutputRequestingAccess: false,
        playbackTelemetry: {
          lastUpdatedAt: null,
          loadPath: 'none',
          preparedAudioUsed: false,
          fallbackHlsLoadUsed: false,
          lastTransitionLatencyMs: null,
          lastAudibleAt: null,
          currentTrackTitle: null,
          currentTrackArtist: null,
          preparedTrackTitle: null,
          preparedTrackArtist: null,
          prepareStatus: 'idle',
          prepareStartedAt: null,
          prepareReadyAt: null,
          prepareError: null,
          lastFallbackReason: null,
          recoveredFromPrepareFailure: false,
          recoveryPath: 'none',
          recoveryError: null,
          prebufferPolicy: 'conservative',
          prebufferSkippedReason: null,
          adaptiveActiveBitrateKbps: null,
          adaptiveBandwidthEstimateKbps: null,
          adaptiveLevelCount: 0,
          adaptiveSwitchCount: 0,
          adaptiveFallbackState: 'none',
          adaptiveNativePlayback: false,
        } as PlaybackTelemetry,
        volume: 1,
        shuffle: false as boolean,
        repeat: "none" as "none" | "one" | "all",
        theme: 'system' as 'light' | 'dark' | 'system',
        resolvedTheme: ((typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light') as 'light' | 'dark',
        reducedMotion: (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) || false,
        mobileVideoBackgrounds: true,
        lastFmApiKey: '',
        lastFmSharedSecret: '',
        lastFmScrobbleEnabled: false as boolean,
        lastFmConnected: false as boolean,
        lastFmUsername: '',
        listenBrainzScrobbleEnabled: false as boolean,
        listenBrainzConnected: false as boolean,
        listenBrainzUsername: '',
        subsonicProviderScrobbleEnabled: false as boolean,
        subsonicProviderLoveSyncEnabled: true as boolean,
        geniusApiKey: '',
        musicBrainzEnabled: false as boolean,
        musicBrainzClientId: '',
        musicBrainzClientSecret: '',
        musicBrainzConnected: false as boolean,
        musicBrainzRedirectUri: '',
        metadataProviderPriority: normaliseMetadataProviderPriority(null),
        theAudioDbApiKey: '',
        fanartTvApiKey: '',
        hasLastFmKey: null,
        hasPopularTracks: null,
        lastFmPlan: null,
        lastFmPlanCheckedAt: null,
        hasYouTubeKey: false,
        hasJamBaseKey: false,
        jambaseEnabled: false as boolean,
        jambaseMaxSubscriptionsPerUser: 10,
        jambaseCacheTtlDays: 7,
        jambaseMonthlyCap: 1000,
        jambaseHardStop: true as boolean,
        youtubeEnabled: false as boolean,
        youtubeApiKey: '',
        youtubeCacheTtlDays: 14,
        youtubeDailyQuotaCap: 9000,
        youtubeHardStop: true as boolean,
        concertsEnabled: false as boolean,
        concertsLat: null as number | null,
        concertsLng: null as number | null,
        concertsLocationLabel: '',
        concertsRadiusKm: 50,
        concertsAutoAddEnabled: false as boolean,
        authToken: null as string | null,
        mediaAccessToken: null as string | null,
        sseAccessToken: null as string | null,
        rememberDevice: true as boolean,
        authExpired: false,
        authExpiredMessage: null as string | null,
        authExpiredUsername: '',
        streamingQuality: 'auto' as 'auto' | '64k' | '128k' | '160k' | '320k' | 'source',
        playbackDebugLogging: false as boolean,
        castDebugLogging: false as boolean,
        playbackSyncMode: 'off' as PlaybackSyncMode,
        playbackSyncUserEnabled: false as boolean,
        syncPlaybackAcrossDevices: false as boolean,
        sessionFollow: null as FollowedOutput | null,
        remoteControlOutputId: null as string | null,
        remoteVolumeIntent: null as number | null,
        playWherePrompt: null as { outputName: string; silent?: boolean } | null,
        settingsTarget: null as { tab: string; section?: string } | null,
        connectedDevices: [] as ConnectedDevice[],
        setConnectedDevices: (devices: ConnectedDevice[]) => set({ connectedDevices: devices }),
        transferPlaybackTo: async (device: ConnectedDevice) => {
          const state = get();
          const sessionId = state.sessionFollow?.sessionId ?? sessionMirror.currentGrant()?.sessionId ?? null;
          const name = device.name || 'that device';
          if (!sessionId) {
            state.addToast(`Nothing to move to ${name} yet.`, 'info');
            return;
          }
          castManager.logSyncEvent('ok', 'sync-transfer-requested', `to=${device.name ?? device.clientId}`);
          try {
            await requestPlaybackTransfer(state.getAuthHeader(), sessionId, device.clientId);
          } catch {
            get().addToast(`${name} isn't reachable.`, 'error');
          }
        },
        playHereOnTransfer: async () => {
          // A device that casts plays the session through its Cast device, so
          // "Play there" means: stop casting and play here, as Stop casting
          // does (the music goes on from where the Cast device was). Before,
          // the transfer was dropped (Andreas, 2026-10-27: the desktop cast,
          // "Chrome on Linux · Play there" on the phone did nothing).
          if (get().castConnected) {
            void castManager.disconnect();
            return;
          }
          // The same as "Play on this device" in the Connect menu: take the
          // output over and play from where the session is. A browser that
          // may not start sound by itself asks for a tap (autoplay).
          if (!get().sessionFollow) return;
          await get().resolvePlayWhere('here');
        },
        openSettingsAt: (tab: string, section?: string) => set({ settingsTarget: { tab, ...(section ? { section } : {}) } }),
        clearSettingsTarget: () => set({ settingsTarget: null }),
        prebufferPolicy: 'conservative' as PrebufferPolicy,
        originalOnAuto: true as boolean,
        currentUser: null as { id: string; username: string; role: string } | null,

        // Last.fm scrobble state
        _scrobbleStartAt: null as number | null,
        _scrobbleEligible: false as boolean,

        isInfinityMode: true as boolean,
        isFetchingInfinity: false as boolean,


        discoveryLevel: 50,
        genreStrictness: 50,
        artistAmnesiaLimit: 50,
        // Standard scrobble threshold (Last.fm/ListenBrainz): ~half a track (or
        // 4 min). 95% was effectively "finish the song", so casual listening
        // recorded no plays and the history-driven Hub sections never populated.
        playedThresholdPercent: 50,
        llmPlaylistDiversity: 50,
        llmVetoMode: 'hard' as LlmVetoMode,
        llmGenreCohesion: 50,
        llmDiscoveryBias: 45,
        llmArtistSpread: 70,
        llmRecoveryStrength: 50,
        llmAdjacentReach: 50,
        llmTracksPerPlaylist: 10,
        llmPlaylistCount: 3,
        audioAnalysisCpu: 'Balanced',
        scannerConcurrency: 'SSD',
        loudnessComputeMode: 'both' as 'lazy' | 'full' | 'both',
        hubGenerationSchedule: 'Daily',
        systemPlaylistConfig: { ...defaultSystemPlaylistConfig },
        hlsLoggingEnabled: false,
        ffmpegLoggingEnabled: false,
        scannerLoggingEnabled: false,
        analyzerLoggingEnabled: false,
        loudnessLoggingEnabled: false,
        logLevel: DEFAULT_LOG_LEVEL,
        openSubsonicEnabled: true,
        loudnessNormEnabled: false as boolean,
        loudnessTargetLufs: -18,
        loudnessPreampDb: 0,
        loudnessMode: 'track' as 'track' | 'album',
        aiConfigured: false,
        aiSettings: null,
        llmConnected: false,
        llmToolSupport: 'untested',
        aiTools: null,
        aiToolCatalog: null,
        turnstileEnabled: false as boolean,
        turnstileSiteKey: '',
        turnstileSecretKey: '',
        autoFolderWalk: false as boolean,

        isSidebarCollapsed: false as boolean,
        setIsSidebarCollapsed: (collapsed: boolean) => set({ isSidebarCollapsed: collapsed }),

        isSidebarOpen: false as boolean,
        setIsSidebarOpen: (open: boolean) => set({ isSidebarOpen: open }),

        sessionHistoryTrackIds: [] as string[],

        // Actions
        checkSetupStatus: async () => {
          try {
            const res = await fetch('/api/setup/status');
            if (!res.ok) throw new Error(await getResponseError(res, 'Could not check setup status.'));
            const data = await res.json();
            if (typeof data.needsSetup !== 'boolean') {
              throw new Error(typeof data.error === 'string' ? data.error : 'Setup status was unavailable.');
            }
            const nextStep = data.nextStep === 'account' || data.nextStep === 'analysis' || data.nextStep === 'library'
              ? data.nextStep as SetupStep
              : null;
            set({
              needsSetup: data.needsSetup,
              setupAdminCreated: typeof data.adminCreated === 'boolean' ? data.adminCreated : null,
              setupOnboardingCompleted: typeof data.onboardingCompleted === 'boolean' ? data.onboardingCompleted : null,
              setupStep: nextStep,
              setupStatusError: null,
              setupCodeRequired: data.setupCodeRequired === true,
            });
          } catch (error) {
            console.error('Failed to check setup status', error);
            const message = error instanceof Error ? error.message : 'Could not check setup status.';
            set({ setupStatusError: message });
          }
        },

        createSetupAdmin: async (username: string, password: string, setupCode?: string) => {
          try {
            const res = await fetch('/api/setup/complete', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ username: username.trim(), password, ...(setupCode ? { setupCode: setupCode.trim() } : {}) }),
            });
            if (!res.ok) {
              return { success: false, error: await getResponseError(res, 'Failed to create the admin account.') };
            }

            const data = await res.json();
            // Setup always starts a remembered session.
            clearSessionAuth();
            set({
              authToken: data.token,
              mediaAccessToken: data.mediaToken ?? null,
              sseAccessToken: data.sseToken ?? null,
              currentUser: data.user || null,
              rememberDevice: true,
              needsSetup: true,
              setupAdminCreated: true,
              setupOnboardingCompleted: false,
              setupStep: 'analysis',
              setupStatusError: null,
              setupCodeRequired: false,
              authExpired: false,
              authExpiredMessage: null,
            });
            return { success: true };
          } catch (error) {
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Network error while creating the admin account.',
            };
          }
        },

        updateSetupProgress: async (nextStep: Exclude<SetupStep, 'account'>) => {
          try {
            const res = await fetch('/api/setup/progress', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', ...get().getAuthHeader() },
              body: JSON.stringify({ nextStep }),
            });
            if (!res.ok) {
              return { success: false, error: await getResponseError(res, 'Failed to save setup progress.') };
            }
            set({ setupStep: nextStep, setupStatusError: null });
            return { success: true };
          } catch (error) {
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Network error while saving setup progress.',
            };
          }
        },

        finalizeSetup: async () => {
          try {
            const res = await fetch('/api/setup/finalize', {
              method: 'POST',
              headers: get().getAuthHeader(),
            });
            if (!res.ok) {
              return { success: false, error: await getResponseError(res, 'Failed to finish setup.') };
            }
            set({ setupOnboardingCompleted: true, setupStatusError: null });
            return { success: true };
          } catch (error) {
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Network error while finishing setup.',
            };
          }
        },

        setIsScanning: (isScanning, phase = 'idle', scanned = 0, total = 0, workers = 0, activeFiles = [], fileName = null) => 
          set({ 
            isScanning, 
            scanPhase: phase, 
            scannedFiles: scanned, 
            totalFiles: total, 
            activeWorkers: workers, 
            activeFiles,
            scanningFile: fileName 
          }),

        setTheme: (theme: 'light' | 'dark' | 'system') => {
          const prefersDark = typeof window !== 'undefined'
            && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
          const resolved = theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
          set({ theme, resolvedTheme: resolved });
          document.documentElement.classList.toggle('dark', resolved === 'dark');
        },

        setReducedMotion: (enabled: boolean) => {
          set({ reducedMotion: enabled });
          if (enabled) {
            document.documentElement.classList.add('reduced-motion');
          } else {
            document.documentElement.classList.remove('reduced-motion');
          }
        },

        setMobileVideoBackgrounds: (enabled: boolean) => {
          set({ mobileVideoBackgrounds: enabled });
        },

        setAuthToken: (token: string, mediaAccessToken: string | null = null, sseAccessToken: string | null = null) => {
          set({
            authToken: token,
            mediaAccessToken,
            sseAccessToken,
            authExpired: false,
            authExpiredMessage: null,
          });
          if (!get().rememberDevice) {
            writeSessionAuth({
              authToken: token,
              mediaAccessToken,
              sseAccessToken,
              currentUser: get().currentUser,
            });
          }
        },

        clearAuthToken: () => {
          const emptyQueue = haltPlaybackForSignOut();
          abortInFlightLibraryFetches();
          clearExternalCache();
          clearSessionAuth();
          clearHubSnapshot();
          clearSeen();
          set({
            ...emptyQueue,
            isLibraryLoading: false,
            isPlaylistsLoading: false,
            authToken: null,
            mediaAccessToken: null,
            sseAccessToken: null,
            currentUser: null,
            authExpired: false,
            authExpiredMessage: null,
            authExpiredUsername: '',
            // The next account's own choice comes from the server.
            ...playbackSyncFrom(get().playbackSyncMode, false),
          });
          persistContinuitySnapshot(true);
        },

        savePlaybackSyncMode: async (mode: PlaybackSyncMode) => {
          const previous = get().playbackSyncMode;
          set(playbackSyncFrom(mode, get().playbackSyncUserEnabled));
          try {
            await postSettings(get().getAuthHeader(), { playbackSyncMode: mode });
          } catch (error) {
            set(playbackSyncFrom(previous, get().playbackSyncUserEnabled));
            get().addToast(error instanceof Error ? error.message : 'Could not change playback sync.', 'error');
          }
        },

        savePlaybackSyncUserEnabled: async (enabled: boolean) => {
          const previous = get().playbackSyncUserEnabled;
          set(playbackSyncFrom(get().playbackSyncMode, enabled));
          try {
            await postSettings(get().getAuthHeader(), { playbackSyncEnabled: enabled });
          } catch (error) {
            set(playbackSyncFrom(get().playbackSyncMode, previous));
            get().addToast(error instanceof Error ? error.message : 'Could not change playback sync.', 'error');
          }
        },

        refreshPlaybackSync: async () => {
          if (!get().authToken) return;
          try {
            const res = await fetch('/api/settings', { headers: get().getAuthHeader() });
            if (!res.ok) return;
            const data = await res.json();
            set(playbackSyncFrom(data.playbackSyncMode, data.playbackSyncEnabled));
          } catch {
            // Offline: keep what we know; the next refresh corrects it.
          }
        },

        expireAuthSession: (message = 'Your session expired. Log in again to continue.') => {
          // Cancel any in-flight library/playlist fetch so it can't resolve after
          // logout and repopulate state with the previous session's data.
          const emptyQueue = haltPlaybackForSignOut();
          abortInFlightLibraryFetches();
          clearExternalCache();
          clearSessionAuth();
          set((state: PlayerState) => ({
          ...emptyQueue,
          authToken: null,
          mediaAccessToken: null,
          sseAccessToken: null,
          currentUser: null,
          authExpired: true,
          authExpiredMessage: message,
          authExpiredUsername: state.currentUser?.username || state.authExpiredUsername || '',
          isLibraryLoading: false,
          isPlaylistsLoading: false,
          isFetchingInfinity: false,
          isScanning: false,
          scanPhase: 'idle',
          scannedFiles: 0,
          totalFiles: 0,
          activeWorkers: 0,
          activeFiles: [],
          scanningFile: null,
        }));
          persistContinuitySnapshot(true);
        },

        login: async (username: string, password: string, rememberDevice = true, turnstileToken?: string, newPassword?: string) => {
          try {
            const res = await fetch('/api/auth/login', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                username,
                password,
                rememberMe: rememberDevice,
                ...(turnstileToken ? { turnstileToken } : {}),
                ...(newPassword ? { newPassword } : {}),
              })
            });
            if (res.ok) {
              const data = await res.json();
              // rememberDevice must land in the same set() as the tokens: the
              // persist partialize reads it to decide whether auth fields are
              // written to localStorage.
              set({
                authToken: data.token,
                mediaAccessToken: data.mediaToken ?? null,
                sseAccessToken: data.sseToken ?? null,
                currentUser: data.user,
                rememberDevice,
                authExpired: false,
                authExpiredMessage: null,
                authExpiredUsername: '',
              });
              if (rememberDevice) {
                clearSessionAuth();
              } else {
                writeSessionAuth({
                  authToken: data.token,
                  mediaAccessToken: data.mediaToken ?? null,
                  sseAccessToken: data.sseToken ?? null,
                  currentUser: data.user,
                });
              }
              return { success: true } as const;
            }
            const data = await res.json().catch(() => null);
            if (res.status === 429) {
              return { success: false, error: data?.error || 'Too many attempts. Try again later.', code: 'rate_limited' } as const;
            }
            return { success: false, error: data?.error || 'Invalid credentials', code: data?.code } as const;
          } catch {
            return { success: false, error: 'Could not reach the server. Check your connection and try again.', code: 'network' } as const;
          }
        },

        register: async (inviteToken: string, username: string, password: string, turnstileToken?: string) => {
          try {
            const res = await fetch('/api/auth/register', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                inviteToken,
                username,
                password,
                ...(turnstileToken ? { turnstileToken } : {}),
              })
            });
            if (res.ok) {
              const data = await res.json();
              // Registration always starts a remembered session.
              clearSessionAuth();
              set({
                authToken: data.token,
                mediaAccessToken: data.mediaToken ?? null,
                sseAccessToken: data.sseToken ?? null,
                currentUser: data.user,
                rememberDevice: true,
                authExpired: false,
                authExpiredMessage: null,
                authExpiredUsername: '',
              });
              return { success: true } as const;
            }
            const data = await res.json().catch(() => null);
            if (res.status === 429) {
              return { success: false, error: data?.error || 'Too many attempts. Try again later.', code: 'rate_limited' } as const;
            }
            return { success: false, error: data?.error || 'Registration failed', code: data?.code } as const;
          } catch {
            return { success: false, error: 'Could not reach the server. Check your connection and try again.', code: 'network' } as const;
          }
        },

        // Helper for Auth Header (JWT Bearer)
        getAuthHeader: () => {
          const { authToken } = get();
          if (authToken) {
            return { 'Authorization': 'Bearer ' + authToken };
          }
          return {} as Record<string, string>;
        },

        hydrateTracks: (tracks: TrackInfo[]) => {
          const { mediaAccessToken, authToken, streamingQuality } = get();
          const token = mediaAccessToken || '';
          const quality = streamingQuality;
          return tracks.map((t) => hydrateServerTrack(t, token, quality));
        },

        setSettings: (settings: Partial<PlayerState>) => {
          const previousStreamingQuality = get().streamingQuality;
          const previousPrebufferPolicy = get().prebufferPolicy;
          set((state: PlayerState) => ({ ...state, ...settings }));
          if (settings.playbackDebugLogging !== undefined) {
            setPlaybackDebugLogging(settings.playbackDebugLogging);
          }
          if (settings.castDebugLogging !== undefined) {
            castManager.setDiagnosticsVerbose(settings.castDebugLogging);
          }
          if (settings.prebufferPolicy && settings.prebufferPolicy !== previousPrebufferPolicy) {
            playbackManager.clearPreparedAudio();
            get().recordPlaybackTelemetry({
              prepareStatus: 'idle',
              preparedTrackTitle: null,
              preparedTrackArtist: null,
              prebufferPolicy: settings.prebufferPolicy,
              prebufferSkippedReason: settings.prebufferPolicy === 'off' ? 'policy-off' : null,
            });
            if (settings.prebufferPolicy !== 'off') {
              prewarmNextFromState(get());
            }
          }
          if (settings.streamingQuality && settings.streamingQuality !== previousStreamingQuality) {
            playbackManager.clearPreparedAudio();
            prewarmNextFromState(get());
          }
          // Live-apply loudness changes to the current track (no track change needed).
          if (settings.loudnessNormEnabled !== undefined || settings.loudnessTargetLufs !== undefined
              || settings.loudnessPreampDb !== undefined || settings.loudnessMode !== undefined) {
            const st = get();
            const cur = st.currentIndex != null ? st.playlist[st.currentIndex] : null;
            if (cur) applyLoudnessForTrack(get, cur, playGeneration);
            else playbackManager.setLoudnessGainDb(null);
          }
        },

        loadSettings: async () => {
          const generation = ++settingsLoadGeneration;
          const token = get().authToken;
          // Only the newest load for this sign-in applies its result.
          const superseded = () => generation !== settingsLoadGeneration || token !== get().authToken;
          try {
            for (let attempt = 0; ; attempt++) {
              await settingsSaveQueue;
              if (superseded()) return;
              const initial = get();
              const saves = settingsSaveCount;
              const authHeaders = get().getAuthHeader();
              const res = await fetch('/api/settings', { headers: authHeaders });
              if (!res.ok) return;
              const data = await res.json();
              if (superseded()) return;
              // A save overlapped the GET: read again rather than apply values
              // from before it (or drop the load). After three tries, apply.
              if (saves !== settingsSaveCount && attempt < 2) continue;
              const loaded = {
                // `null` is a setting nobody has saved yet, as on a new server.
                discoveryLevel: data.discoveryLevel ?? 50,
                genreStrictness: data.genreStrictness ?? 50,
                artistAmnesiaLimit: data.artistAmnesiaLimit ?? 50,
                playedThresholdPercent: Number(data.playedThresholdPercent ?? 50),
                llmPlaylistDiversity: data.llmPlaylistDiversity ?? 50,
                llmVetoMode: data.llmVetoMode === 'adaptive' ? 'adaptive' : 'hard',
                llmGenreCohesion: data.llmGenreCohesion ?? data.genreBlendWeight ?? 50,
                llmDiscoveryBias: data.llmDiscoveryBias ?? 45,
                llmArtistSpread: data.llmArtistSpread ?? 70,
                llmRecoveryStrength: data.llmRecoveryStrength ?? 50,
                llmAdjacentReach: data.llmAdjacentReach ?? 50,
                llmTracksPerPlaylist: data.llmTracksPerPlaylist ?? 10,
                // 2, 3, 6 or 9 (shared/hubPlaylists.ts); a saved 5 becomes 6.
                llmPlaylistCount: normalizeHubPlaylistCount(data.llmPlaylistCount ?? 3),
                audioAnalysisCpu: data.audioAnalysisCpu || 'Balanced',
                scannerConcurrency: data.scannerConcurrency || 'SSD',
                loudnessComputeMode: (data.loudnessComputeMode === 'lazy' || data.loudnessComputeMode === 'full') ? data.loudnessComputeMode : 'both',
                hubGenerationSchedule: normalizeHubGenerationSchedule(data.hubGenerationSchedule),
                systemPlaylistConfig: normalizeSystemPlaylistConfig(data.systemPlaylistConfig),
                hlsLoggingEnabled: data.hlsLoggingEnabled === true,
                ffmpegLoggingEnabled: data.ffmpegLoggingEnabled === true,
                scannerLoggingEnabled: data.scannerLoggingEnabled === true,
                analyzerLoggingEnabled: data.analyzerLoggingEnabled === true,
                loudnessLoggingEnabled: data.loudnessLoggingEnabled === true,
                logLevel: isLogLevel(data.logLevel) ? data.logLevel : DEFAULT_LOG_LEVEL,
                openSubsonicEnabled: data.openSubsonicEnabled !== false,
                ...playbackSyncFrom(data.playbackSyncMode, data.playbackSyncEnabled),
                loudnessNormEnabled: data.loudnessNormEnabled === true,
                loudnessTargetLufs: typeof data.loudnessTargetLufs === 'number' ? data.loudnessTargetLufs : -18,
                loudnessPreampDb: typeof data.loudnessPreampDb === 'number' ? data.loudnessPreampDb : 0,
                loudnessMode: data.loudnessMode === 'album' ? 'album' : 'track',
                // A server from before #326 says nothing of aiConfigured: its rule was a base URL and a model.
                aiConfigured: typeof data.aiConfigured === 'boolean' ? data.aiConfigured : Boolean(data.llmBaseUrl && data.llmModelName),
                aiSettings: data.aiSettings && typeof data.aiSettings === 'object' ? data.aiSettings : null,
                llmToolSupport: data.llmToolSupport === 'supported' || data.llmToolSupport === 'unsupported' ? data.llmToolSupport : 'untested',
                aiTools: data.aiTools && typeof data.aiTools === 'object' ? data.aiTools : null,
                aiToolCatalog: data.aiToolCatalog && typeof data.aiToolCatalog === 'object' ? data.aiToolCatalog : null,
                lastFmApiKey: data.lastFmApiKey || '',
                lastFmSharedSecret: data.lastFmSharedSecret || '',
                lastFmScrobbleEnabled: data.lastFmScrobbleEnabled ?? false,
                lastFmConnected: data.lastFmConnected ?? false,
                lastFmUsername: data.lastFmUsername || '',
                listenBrainzScrobbleEnabled: data.listenBrainzScrobbleEnabled ?? false,
                listenBrainzConnected: data.listenBrainzConnected ?? false,
                listenBrainzUsername: data.listenBrainzUsername || '',
                subsonicProviderScrobbleEnabled: data.subsonicProviderScrobbleEnabled === true,
                // On unless explicitly turned off — an unset value means never changed.
                subsonicProviderLoveSyncEnabled: data.subsonicProviderLoveSyncEnabled !== false && data.subsonicProviderLoveSyncEnabled !== 'false',
                geniusApiKey: data.geniusApiKey || '',
                musicBrainzEnabled: data.musicBrainzEnabled ?? false,
                musicBrainzClientId: data.musicBrainzClientId || '',
                musicBrainzClientSecret: data.musicBrainzClientSecret || '',
                musicBrainzConnected: data.musicBrainzConnected ?? false,
                musicBrainzRedirectUri: data.musicBrainzRedirectUri || '',
                metadataProviderPriority: normaliseMetadataProviderPriority(data.metadataProviderPriority),
                theAudioDbApiKey: data.theAudioDbApiKey || '',
                fanartTvApiKey: data.fanartTvApiKey || '',
                autoFolderWalk: data.autoFolderWalk === 'true' || data.autoFolderWalk === true,
                turnstileEnabled: data.turnstileEnabled === true,
                turnstileSiteKey: data.turnstileSiteKey || '',
                turnstileSecretKey: data.turnstileSecretKey || '',
                hasLastFmKey: data.hasLastFmKey ?? null,
                // An older server only knows Last.fm.
                hasPopularTracks: data.hasPopularTracks ?? data.hasLastFmKey ?? null,
                lastFmPlan: isLastFmPlan(data.lastFmPlan) ? data.lastFmPlan : null,
                lastFmPlanCheckedAt: typeof data.lastFmPlanCheckedAt === 'string' ? data.lastFmPlanCheckedAt : null,
                hasYouTubeKey: data.hasYouTubeKey ?? false,
                hasJamBaseKey: data.hasJamBaseKey ?? false,
                jambaseEnabled: data.jambaseEnabled ?? false,
                jambaseMaxSubscriptionsPerUser: typeof data.jambaseMaxSubscriptionsPerUser === 'number' ? data.jambaseMaxSubscriptionsPerUser : 10,
                jambaseCacheTtlDays: typeof data.jambaseCacheTtlDays === 'number' ? data.jambaseCacheTtlDays : 7,
                jambaseMonthlyCap: typeof data.jambaseMonthlyCap === 'number' ? data.jambaseMonthlyCap : 1000,
                jambaseHardStop: data.jambaseHardStop ?? true,
                youtubeEnabled: data.youtubeEnabled ?? false,
                youtubeApiKey: data.youtubeApiKey || '',
                youtubeCacheTtlDays: typeof data.youtubeCacheTtlDays === 'number' ? data.youtubeCacheTtlDays : 14,
                youtubeDailyQuotaCap: typeof data.youtubeDailyQuotaCap === 'number' ? data.youtubeDailyQuotaCap : 9000,
                youtubeHardStop: data.youtubeHardStop ?? true,
                concertsEnabled: data.concertsEnabled ?? false,
                concertsLat: typeof data.concertsLat === 'number' ? data.concertsLat : null,
                concertsLng: typeof data.concertsLng === 'number' ? data.concertsLng : null,
                concertsLocationLabel: data.concertsLocationLabel || '',
                concertsRadiusKm: typeof data.concertsRadiusKm === 'number' ? data.concertsRadiusKm : 50,
                concertsAutoAddEnabled: data.concertsAutoAddEnabled ?? false
              } satisfies Partial<PlayerState>;
              const merged: Partial<PlayerState> = { ...loaded };
              const values: Record<string, string | undefined> = {};
              for (const key of settingsFields) {
                values[key] = JSON.stringify(loaded[key]);
                if (initial[key] !== get()[key]) delete merged[key];
              }
              savedSettings = { token: initial.authToken, values };
              set(merged);

              // Is the saved AI reachable? Lists its models only: no question is asked.
              if (data.aiConfigured && data.aiSettings) {
                try {
                  const healthRes = await fetch('/api/health/llm', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', ...authHeaders },
                    body: JSON.stringify({ listOnly: true })
                  });
                  const healthData = await healthRes.json();
                  set({ llmConnected: healthRes.ok && healthData.status === 'ok' });
                } catch {
                  set({ llmConnected: false });
                }
              }
              return;
            }
          } catch (e) {
            console.error('Failed to load DB settings', e);
          }
        },

        // Logging toggles persist immediately. Exclude them from saveSettings's
        // bulk payload so closing the dialog cannot overwrite an in-flight toggle.
        setServerLogging: async (key, enabled) => {
          const res = await fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...get().getAuthHeader() },
            body: JSON.stringify({ [key]: enabled }),
          });
          if (!res.ok) {
            const data = await res.json().catch(() => null);
            throw new Error(data?.error || 'Could not save logging setting');
          }
          set({ [key]: enabled });
        },

        setServerLogLevel: async (level) => {
          const res = await fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...get().getAuthHeader() },
            body: JSON.stringify({ logLevel: level }),
          });
          if (!res.ok) {
            const data = await res.json().catch(() => null);
            throw new Error(data?.error || 'Could not save the log level');
          }
          set({ logLevel: level });
        },

        saveSettings: async () => {
          const token = get().authToken;
          const save = async () => {
            if (get().authToken !== token) return;
            const baseline = savedSettings;
            const state = get();
            const patch = Object.fromEntries(settingsFields
              .filter(key => JSON.stringify(state[key]) !== baseline.values[key])
              .map(key => [key, state[key]]));
            if (!Object.keys(patch).length) return;
            ++settingsSaveCount;
            let res: Response;
            try {
              res = await fetch('/api/settings', {
                method: 'POST', headers: { 'Content-Type': 'application/json', ...state.getAuthHeader() },
                body: JSON.stringify(patch),
              });
            } finally {
              ++settingsSaveCount;
            }
            if (!res.ok) throw new Error(await getResponseError(res, 'Could not save settings'));
            if (get().authToken !== token || savedSettings?.token !== token) return;
            for (const key of Object.keys(patch)) savedSettings.values[key] = JSON.stringify(patch[key]);
            clearExternalCache(Object.keys(patch));
          };
          const pending = settingsSaveQueue.then(save);
          settingsSaveQueue = pending.catch(() => {});
          return pending;
        },
        toggleInfinityMode: () => {
          const state = get();
          const newMode = !state.isInfinityMode;
          set({ isInfinityMode: newMode });
          if (newMode && !isFollowingAnotherDevice(get())) {
            get().ensureInfinityQueue();
          }
        },

        ensureInfinityQueue: async () => {
          if (infinityTopUp) return infinityTopUp;
          // The queue here is a copy of the playing device's; topping it up
          // here would only diverge from it (prod 2026-10-14).
          if (isFollowingAnotherDevice(get())) return;
          // This device plays the session (or casts to a receiver that does):
          // the server keeps its Infinity (Phase 4), so two devices never
          // append for one gap.
          if (serverKeepsInfinity(get())) return;
          if (!get().isInfinityMode || get().isFetchingInfinity) return;
          // One bounded worker fills three upcoming slots. Yield first so its
          // promise exists before any store subscriber can ask for another top-up.
          infinityTopUp = Promise.resolve().then(async () => {
            for (let attempt = 0; attempt < 3; attempt++) {
              const before = get();
              const remaining = Math.max(0, before.playlist.length - 1 - (before.currentIndex ?? 0));
              if (!before.isInfinityMode || before.isFetchingInfinity || before.playlist.length === 0 || remaining >= 3) break;
              const length = before.playlist.length;
              await get().fetchNextInfinityTrack(true);
              // Exhaustion, duplicate, error or a replaced queue must not spin.
              const after = get();
              if (after.playlist.length !== length + 1 ||
                  before.playlist.some((entry, index) => entry.id !== after.playlist[index]?.id)) break;
            }
          }).finally(() => { infinityTopUp = null; });
          return infinityTopUp;
        },

        fetchNextInfinityTrack: async (isPrefetch = false) => {
          const state = get();
          if (state.isFetchingInfinity) return;
          // The server keeps Infinity for the session this device plays.
          if (serverKeepsInfinity(get())) return;
          
          set({ isFetchingInfinity: true });
          try {
            const authHeaders = state.getAuthHeader();
            const currentId = state.currentIndex === null ? undefined : state.playlist[state.currentIndex]?.id;
            const history = currentId && state.sessionHistoryTrackIds.at(-1) !== currentId
              ? [...state.sessionHistoryTrackIds, currentId].slice(-50)
              : state.sessionHistoryTrackIds;
            const excludeTrackIds = Array.from(new Set(state.playlist
              .slice(Math.max(0, (state.currentIndex ?? 0) - 50))
              .map(track => track.id))).slice(0, 200);
            const payload = {
              sessionHistoryTrackIds: history,
              exclude: excludeTrackIds,
              // The recommendation is appended, so it continues from the end of
              // the queue as it stands now (Infinity picks included), not from
              // whatever happened to play last.
              seedTrackIds: state.playlist.slice(-10).map(track => track.id),
              settings: {
                discoveryLevel: state.discoveryLevel,
                genreStrictness: state.genreStrictness,
                artistAmnesiaLimit: state.artistAmnesiaLimit,
              }
            };
            const recommended = await fetchNextRecommendation(authHeaders, payload);
            if (!isPrefetch) {
              // The queue ran out while we were asking. If the listener queued
              // something meanwhile, play that rather than skipping past it;
              // the next top-up still follows its usual path.
              const now = get();
              if (now.currentIndex !== null && now.currentIndex + 1 < now.playlist.length) {
                void now.playAtIndex(now.currentIndex + 1);
                return;
              }
            }
            if (recommended) {
              const latest = get();
              // A prefetch never delivers into a different or edited queue. At
              // the end of the queue there is nothing else to play, so append.
              if (isPrefetch && (latest.playlist.length !== state.playlist.length || state.playlist.some((entry, index) =>
                  entry.id !== latest.playlist[index]?.id || entry.queueEntryId !== latest.playlist[index]?.queueEntryId))) return;
              // An older server or a queue edit during the request must not
              // append a track we already hold. Do not undo Infinity-off.
              if (isPrefetch && !latest.isInfinityMode) return;
              if (latest.playlist.slice(Math.max(0, (latest.currentIndex ?? 0) - 50))
                .some(track => track.id === recommended.id)) {
                if (!isPrefetch) get().stop();
                return;
              }
              const { mediaAccessToken, authToken, streamingQuality } = latest;
              const token = mediaAccessToken || '';

              const track = {
                ...toLegacyTrack(recommended, token, streamingQuality),
                isInfinity: true,
              };
              get().addTrackToPlaylist(track, { atEnd: true });
              if (!isPrefetch) {
                get().playAtIndex(latest.playlist.length); // Play the newly appended track
              }
            } else if (!isPrefetch) {
              get().stop();
            }
          } catch (e) {
            console.error("Failed to fetch infinity track", e);
            if (!isPrefetch) get().stop();
          } finally {
            set({ isFetchingInfinity: false });
          }
        },

        fetchLibraryFromServer: async () => {
          // Dedup: a second caller (init + health poller) joins the in-flight request.
          if (inFlightLibraryFetch) return inFlightLibraryFetch;
          libraryFetchAbort?.abort();
          const ac = new AbortController();
          libraryFetchAbort = ac;
          set({ isLibraryLoading: true, libraryError: null });

          // Queue rehydration (replaces the old full-library load + reconcile):
          // the restored play queue may contain tracks deleted since last
          // session, and its stream URLs were built with a possibly-stale
          // token. Prune missing ids via a tiny existence check and rebuild
          // URLs from each track's path — no full track list needed.
          const reconcileQueue = (): Promise<void> => {
            if (inFlightTracksFetch) return inFlightTracksFetch;
            const p = (async () => {
            try {
              const queue = get().playlist;
              if (queue.length === 0) return;
              const ids = queue.map((t) => t.id);
              let existing = new Set<string>(ids);
              try {
                const authHeaders = get().getAuthHeader();
                const res = await fetch('/api/library/tracks/exists', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...authHeaders },
                  body: JSON.stringify({ ids }),
                  signal: ac.signal,
                });
                if (res.ok) {
                  const data = await res.json();
                  if (Array.isArray(data.ids)) existing = new Set<string>(data.ids);
                }
              } catch (e) {
                if (isAbortError(e) || ac.signal.aborted) return;
                // On a network hiccup, keep the queue as-is rather than pruning.
              }

              const { mediaAccessToken, authToken, streamingQuality } = get();
              if (ac.signal.aborted) return;
              const token = mediaAccessToken || '';
              const quality = streamingQuality;

              set((state: PlayerState): Partial<PlayerState> => {
                const currentTrack = state.currentIndex !== null ? state.playlist[state.currentIndex] : null;
                const nextQueue = state.playlist
                  .filter((t) => existing.has(t.id))
                  .map((t) => (t.path ? { ...t, ...buildTrackUrls(t.id, t.path, token, quality, (t as any).artHash, t.artUrl) } : t));
                let nextIndex = state.currentIndex;
                if (currentTrack) {
                  if (!existing.has(currentTrack.id)) {
                    playbackManager.stop();
                    nextIndex = null;
                  } else {
                    const remapped = nextQueue.findIndex((t) => t.id === currentTrack.id);
                    nextIndex = remapped >= 0 ? remapped : null;
                  }
                }
                return { playlist: nextQueue, currentIndex: nextIndex };
              });
            } catch (e) {
              if (isAbortError(e) || ac.signal.aborted) return;
              console.error('Failed to reconcile queue', e);
            }
            })().finally(() => {
              if (inFlightTracksFetch === p) inFlightTracksFetch = null;
            });
            inFlightTracksFetch = p;
            return p;
          };

          const queueReconciled = reconcileQueue();
          const run = (async () => {
          try {
            const authHeaders = get().getAuthHeader();
            // Publish the first cold page immediately. Limit copies of the growing
            // list during fast page walks; refreshes keep the old list until complete.
            const loadEntities = async <T, U>(
              path: string, map: (value: T) => U, hasExisting: boolean,
              publish: (values: U[]) => void,
            ) => {
              const values: U[] = [];
              let lastPublish = -Infinity;
              await norsonaApiAllPages<T>(path, authHeaders, ac.signal, (items, complete) => {
                values.push(...items.map(map));
                const now = performance.now();
                if (complete || (!hasExisting && now - lastPublish >= 150)) {
                  publish([...values]);
                  lastPublish = now;
                }
              });
            };
            // A slow or failed list must not hold back the other lists. Keep
            // the deduplication lock until every chain settles, even on error.
            const loadCatalog = async () => {
              const userId = get().currentUser?.id;
              const route = typeof location !== 'undefined' ? location.pathname : '';
              const validation = userId && typeof indexedDB !== 'undefined'
                ? loadCatalogSnapshot(userId, authHeaders, ac.signal, (seen) => {
                  // As last seen until the server says whether it still holds.
                  const now = get();
                  if (!now.artists.length && !now.albums.length && !now.genres.length) {
                    set({ artists: seen.artists, albums: seen.albums, genres: seen.genres });
                  }
                }).catch(() => undefined) : undefined;
              if (route === '/library' || /^\/(library\/(artist|album)\/|playlists\/)/.test(route)) {
                const routes = await import('../utils/routePrefetch');
                const warm = route === '/library' ? routes.prefetchHub
                  : route.startsWith('/playlists/') ? routes.prefetchPlaylistDetail
                  : route.startsWith('/library/artist/') ? routes.prefetchArtistDetail : routes.prefetchAlbumDetail;
                await warm().catch(() => {});
              }
              const cache = validation ? await validation : undefined;
              ac.signal.throwIfAborted();
              if (cache?.catalog) {
                const { artists, albums, genres } = cache.catalog;
                set({ artists, albums, genres });
                return;
              }
              const lists = await Promise.allSettled([
                loadEntities('/artists', mapApiV1Artist, get().artists.length > 0, artists => set({ artists })),
                loadEntities('/albums', mapApiV1Album, get().albums.length > 0, albums => set({ albums })),
                loadEntities('/genres', mapApiV1Genre, get().genres.length > 0, genres => set({ genres })),
              ]);
              const failure = lists.find(result => result.status === 'rejected');
              if (failure?.status === 'rejected') throw failure.reason;
              if (cache && !ac.signal.aborted) {
                const { artists, albums, genres } = get();
                void cache.save({ artists, albums, genres }).catch(() => {});
              }
            };
            const results = await Promise.allSettled([
              loadCatalog(),
              (async () => {
                const res = await fetch('/api/library/directories', { headers: authHeaders, signal: ac.signal });
                const data = res.ok ? await res.json() : { directories: [] };
                if (!ac.signal.aborted) {
                  const folders: Array<{ path: string; name: string | null }> = Array.isArray(data.folders) ? data.folders : [];
                  set({
                    libraryFolders: data.directories || [],
                    libraryFolderNames: Object.fromEntries(folders.filter(f => f.name).map(f => [f.path, f.name as string])),
                  });
                }
              })(),
            ]);
            if (ac.signal.aborted) return;
            const failure = results.find(result => result.status === 'rejected');
            if (failure?.status === 'rejected') throw failure.reason;
            set({ isLibraryLoading: false });
          } catch (e) {
            // Aborted on logout — drop silently; don't surface an error or clear loading.
            if (isAbortError(e) || ac.signal.aborted) return;
            console.error("Failed to fetch library from server", e);
            const msg = "Couldn't reach the server to load your library.";
            set({ isLibraryLoading: false, libraryError: msg });
            get().addToast(msg, 'error', { actionLabel: 'Retry', onAction: () => { void get().fetchLibraryFromServer(); } });
          } finally {
            await queueReconciled;
            if (libraryFetchAbort === ac) {
              libraryFetchAbort = null;
              inFlightLibraryFetch = null;
            }
          }
          })();
          inFlightLibraryFetch = run;
          return run;
        },

        // On-demand: load the full track list into `library` for the admin
        // tools that still need per-track data (the manual artist merge).
        // The main app no longer loads this at boot. Deduped; no-op once present.
        ensureFullLibraryLoaded: async () => {
          if (get().library.length > 0) return;
          if (inFlightFullLibrary) return inFlightFullLibrary;
          const p = (async () => {
            try {
              const authHeaders = get().getAuthHeader();
              const res = await fetch('/api/library/tracks', { headers: authHeaders });
              if (!res.ok) return;
              const data = await res.json();
              const { mediaAccessToken, authToken, streamingQuality } = get();
              const token = mediaAccessToken || '';
              const quality = streamingQuality;
              set({ library: (data.tracks || []).map((t: TrackInfo) => hydrateServerTrack(t, token, quality)) });
            } catch (e) {
              console.error('Failed to load full library on demand', e);
            } finally {
              inFlightFullLibrary = null;
            }
          })();
          inFlightFullLibrary = p;
          return p;
        },

        fetchPlaylistsFromServer: async () => {
           if (inFlightPlaylistsFetch) return inFlightPlaylistsFetch;
           playlistsFetchAbort?.abort();
           const ac = new AbortController();
           playlistsFetchAbort = ac;
           set({ isPlaylistsLoading: true, playlistsError: null });
           const run = (async () => {
           try {
              const authHeaders = get().getAuthHeader();
              const userId = get().currentUser?.id;
              let answered = false;
              // A fresh start: the list as last seen, until the server answers.
              if (get().playlists.length === 0) {
                void readSeen<ApiV1PlaylistSummary[]>(userId, PLAYLISTS_SEEN).then((seen) => {
                  if (!seen || answered || ac.signal.aborted) return;
                  set((state) => state.playlists.length > 0 ? {} : { playlists: mapApiV1PlaylistSummaries(seen, state.mediaAccessToken || '', []) });
                });
              }
              const playlists = await norsonaApiRequest<ApiV1PlaylistSummary[]>('/playlists/summaries', authHeaders, { signal: ac.signal });
              answered = true;
              rememberSeen(userId, PLAYLISTS_SEEN, playlists);
              set((state) => ({ playlists: mapApiV1PlaylistSummaries(playlists, state.mediaAccessToken || '', state.playlists) }));
           } catch (e) {
              if (isAbortError(e) || ac.signal.aborted) return; // aborted on logout
              console.error("Failed to fetch playlists from server", e);
              set({ playlistsError: "Couldn't reach the server to load playlists." });
           } finally {
              if (!ac.signal.aborted) set({ isPlaylistsLoading: false });
              if (playlistsFetchAbort === ac) playlistsFetchAbort = null;
              inFlightPlaylistsFetch = null;
           }
           })();
           inFlightPlaylistsFetch = run;
           return run;
        },

        // Manual playlists owned by other users, for the discovery rail; like the
        // own list without tracks, which `loadPlaylistTracks` reads when asked.
        fetchDiscoverPlaylists: async () => {
           try {
              const authHeaders = get().getAuthHeader();
              const userId = get().currentUser?.id;
              let answered = false;
              if (get().discoverPlaylists.length === 0) {
                void readSeen<ApiV1PlaylistSummary[]>(userId, DISCOVER_SEEN).then((seen) => {
                  if (!seen || answered || get().currentUser?.id !== userId) return;
                  set((state) => state.discoverPlaylists.length > 0 ? {} : { discoverPlaylists: mapApiV1PlaylistSummaries(seen, state.mediaAccessToken || '', []) });
                });
              }
              const playlists = await norsonaApiRequest<ApiV1PlaylistSummary[]>('/playlists/discover/summaries', authHeaders);
              answered = true;
              if (get().currentUser?.id === userId) rememberSeen(userId, DISCOVER_SEEN, playlists);
              set((state) => ({ discoverPlaylists: mapApiV1PlaylistSummaries(playlists, state.mediaAccessToken || '', state.discoverPlaylists) }));
           } catch (e) {
              console.error('Failed to fetch discoverable playlists', e);
           }
        },

        // Fetch a single playlist with its tracks and upsert it into the
        // playlists array. Returns false when the playlist is not accessible
        // (404 / unauthenticated / network failure).
        fetchPlaylistFromServer: async (playlistId: string) => {
           try {
              await readPlaylist(playlistId);
              return true;
           } catch (e) {
              console.error('Failed to fetch single playlist from server', e);
              return false;
           }
        },

        // A playlist's tracks: the loaded ones, or read now when they never
        // were or the list was read again since. Throws when the server
        // doesn't answer, so nobody plays or saves a list that isn't complete.
        loadPlaylistTracks: async (playlistId: string) => {
           const find = () => get().playlists.find((p) => p.id === playlistId)
             ?? get().discoverPlaylists.find((p) => p.id === playlistId);
           const known = find();
           if (known?.tracks && !known.tracksStale) return known.tracks;
           const read = await readPlaylist(playlistId);
           // A change made meanwhile is in the store, not in the answer.
           return find()?.tracks ?? read.tracks;
        },

        createPlaylist: async (title: string, description?: string) => {
           try {
              const authHeaders = get().getAuthHeader();
              const created = await norsonaApiRequest<ApiV1Playlist>('/playlists', authHeaders, {
                 method: 'POST',
                 headers: { 'Content-Type': 'application/json' },
                 body: JSON.stringify({ title, description })
              });
              const { mediaAccessToken, authToken, streamingQuality } = get();
              const mapped = mapApiV1Playlist(created, mediaAccessToken || '', streamingQuality);
              set({ playlists: [mapped, ...get().playlists] });
              return mapped;
           } catch (e) {
               console.error("Failed to create playlist", e);
            }
            return null;
         },

         deletePlaylist: async (playlistId: string) => {
            try {
               const authHeaders = get().getAuthHeader();
               await norsonaApiRequest(`/playlists/${encodeURIComponent(playlistId)}`, authHeaders, { method: 'DELETE' });
               set({ playlists: get().playlists.filter((p: Playlist) => p.id !== playlistId) });
            } catch (e) {
               console.error("Failed to delete playlist", e);
            }
         },

         togglePin: async (playlistId: string, pinned: boolean) => {
            try {
               const authHeaders = get().getAuthHeader();
               await norsonaApiRequest(`/playlists/${encodeURIComponent(playlistId)}/state`, authHeaders, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ pinned })
               });
               set({
                  playlists: get().playlists.map((p: Playlist) =>
                     p.id === playlistId ? { ...p, pinned } : p
                  )
               });
            } catch (e) {
               console.error("Failed to toggle pin", e);
            }
         },

         togglePlaylistPrivacy: async (playlistId: string, isPrivate: boolean) => {
            const previousPlaylists = get().playlists;
            set({
               playlists: previousPlaylists.map((p: Playlist) =>
                  p.id === playlistId ? { ...p, isPrivate } : p
               ),
            });
            try {
               const authHeaders = get().getAuthHeader();
               await norsonaApiRequest(`/playlists/${encodeURIComponent(playlistId)}/state`, authHeaders, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ private: isPrivate }),
               });
            } catch (e) {
               set({ playlists: previousPlaylists });
               console.error('Failed to update playlist privacy', e);
               throw e;
            }
         },

         updatePlaylistMeta: async (playlistId: string, updates: { title?: string; description?: string }) => {
            const previousPlaylists = get().playlists;
            const target = previousPlaylists.find((p: Playlist) => p.id === playlistId);
            if (!target) return;

            // Optimistic local update; reverted if the server rejects.
            set({
               playlists: previousPlaylists.map((p: Playlist) =>
                  p.id === playlistId ? { ...p, ...updates } : p
               ),
            });

            try {
               const authHeaders = get().getAuthHeader();
               await norsonaApiRequest(`/playlists/${encodeURIComponent(playlistId)}`, authHeaders, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(updates),
               });
            } catch (e) {
               set({ playlists: previousPlaylists });
               console.error(`Failed to update playlist ${playlistId}`, e);
               throw e;
            }
         },

         // `trackIds` is the playlist's whole new list.
         replaceTracksInUserPlaylist: async (playlistId: string, trackIds: string[]) => {
           const nextTrackIds = dedupeTrackIds(trackIds);
           const before = get().playlists.find((playlist) => playlist.id === playlistId);
           if (!before) return;

           const write = playlistWrites.get(playlistId) ?? { latest: 0, pending: 0 };
           playlistWrites.set(playlistId, write);
           const mine = ++write.latest;
           write.pending++;

           if (before.tracks) {
             const optimistic = {
               tracks: hydratePlaylistTracks(
                 nextTrackIds,
                 get().library,
                 before.tracks,
                 get().mediaAccessToken || get().authToken || '',
                 get().streamingQuality
               ),
               tracksStale: false,
             };
             set((state) => ({ playlists: state.playlists.map((p) => p.id === playlistId ? { ...p, ...optimistic } : p) }));
           }

           try {
             const saved = await norsonaApiRequest<ApiV1Playlist>(`/playlists/${encodeURIComponent(playlistId)}/tracks`, get().getAuthHeader(), {
               method: 'PUT',
               headers: { 'Content-Type': 'application/json' },
               body: JSON.stringify({ trackIds: nextTrackIds }),
             });
             // The answer is the playlist as saved. A newer change is already
             // shown, and an older answer would take it away again.
             if (mine === write.latest) {
               const { mediaAccessToken, streamingQuality } = get();
               const populated = mapApiV1Playlist(saved, mediaAccessToken || '', streamingQuality);
               set((state) => ({ playlists: withPlaylist(state.playlists, populated) }));
             }
           } catch (e) {
             // Same rule for going back: never over a newer change.
             if (mine === write.latest) {
               set((state) => ({
                 playlists: state.playlists.map((p) => p.id === playlistId ? { ...p, tracks: before.tracks, tracksStale: true } : p),
               }));
             }
             console.error(`Failed to replace tracks in playlist ${playlistId}`, e);
             throw e;
           } finally {
             write.pending--;
           }
         },

         addTracksToUserPlaylist: async (playlistId: string, trackIds: string[]) => {
           try {
             // The server takes the whole list, so without the tracks already
             // there the playlist would be emptied but for these.
             const existing = await get().loadPlaylistTracks(playlistId);
             await get().replaceTracksInUserPlaylist(playlistId, [
               // Read after the wait: another add may have just been shown.
               ...(get().playlists.find((p) => p.id === playlistId)?.tracks ?? existing).map((track) => track.id),
               ...trackIds,
             ]);
           } catch (e) {
             console.error(`Failed to add tracks to playlist ${playlistId}`, e);
             throw e;
           }
        },

        addTracksToLibrary: (newTracks: TrackInfo[]) => set((state: PlayerState) => {
          const existingIds = new Set(state.library.map(t => t.id));
          const uniqueNew = newTracks.filter(t => !existingIds.has(t.id));
          if (uniqueNew.length === 0) return state;
          return { library: [...state.library, ...uniqueNew] };
        }),

        toggleTrackLove: async (track: TrackInfo) => {
          if (!track?.id) return;
          const nextLoved = !track.isLoved;
          const applyLoved = (isLoved: boolean) => set((state: PlayerState) => {
            const updateTrack = (candidate: TrackInfo) =>
              candidate.id === track.id ? { ...candidate, isLoved } : candidate;
            return {
              library: state.library.map(updateTrack),
              playlist: state.playlist.map(updateTrack),
              playlists: state.playlists.map((playlist) => ({
                ...playlist,
                tracks: playlist.tracks?.map(updateTrack),
              })),
              contextMenu: state.contextMenu && state.contextMenu.track.id === track.id
                ? { ...state.contextMenu, track: { ...state.contextMenu.track, isLoved } }
                : state.contextMenu,
              // Lets server-fetched tracks (detail/search views, held in
              // component state) reflect the toggle immediately.
              lovedOverlay: { ...state.lovedOverlay, [track.id]: isLoved },
            };
          });

          applyLoved(nextLoved);

          try {
            const authHeaders = get().getAuthHeader();
            const data = await norsonaApiRequest<{ providers?: Array<{ status?: string }> }>(
              `/tracks/${encodeURIComponent(track.id)}/loved`,
              authHeaders,
              {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ loved: nextLoved }),
              },
            );
            const failedProviders = Array.isArray(data?.providers)
              ? data.providers.filter((provider: any) => provider.status === 'failed')
              : [];
            if (failedProviders.length > 0) {
              get().addToast('Saved locally; one provider sync failed', 'info');
            }
          } catch (error) {
            applyLoved(!!track.isLoved);
            get().addToast('Failed to update like', 'error');
            console.error('Failed to update loved track', error);
            throw error;
          }
        },

        addLibraryFolder: async (folderPath: string, options: AddLibraryFolderOptions = {}) => {
          const normalizedPath = folderPath.trim();
          if (!normalizedPath) {
            return { success: false, error: 'Enter an absolute directory path.' };
          }

          if (get().libraryFolders.includes(normalizedPath)) {
            if (options.scan !== false) await get().rescanLibrary(normalizedPath);
            return { success: true };
          }

          try {
            const authHeaders = get().getAuthHeader();
            const response = await fetch('/api/library/add', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...authHeaders },
              body: JSON.stringify({ path: normalizedPath, ...(options.name?.trim() ? { name: options.name.trim() } : {}) })
            });
            if (!response.ok) {
              return {
                success: false,
                error: await getResponseError(response, 'Failed to add the directory.'),
              };
            }
            const added = await response.json().catch(() => ({})) as { name?: string | null };

            set((state: PlayerState) => ({
              libraryFolders: state.libraryFolders.includes(normalizedPath)
                ? state.libraryFolders
                : [...state.libraryFolders, normalizedPath],
              libraryFolderNames: added.name
                ? { ...state.libraryFolderNames, [normalizedPath]: added.name }
                : state.libraryFolderNames,
            }));

            if (options.scan !== false) await get().rescanLibrary(normalizedPath);
            return { success: true };
          } catch (error) {
            console.error('Failed to add and scan folder', error);
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Network error while adding the directory.',
            };
          }
        },

        removeLibraryFolder: async (folderPath: string) => {
          set((state: PlayerState) => ({
            libraryFolders: state.libraryFolders.filter((f: string) => f !== folderPath)
          }));
          
          try {
            const authHeaders = get().getAuthHeader();
            await fetch('/api/library/remove', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...authHeaders },
              body: JSON.stringify({ path: folderPath })
            });
            await get().fetchLibraryFromServer();
          } catch (e) {
            console.error('Failed to remove folder from backend', e);
          }
        },

        renameLibraryFolder: async (folderPath: string, name: string) => {
          try {
            const response = await fetch('/api/library/rename', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...get().getAuthHeader() },
              body: JSON.stringify({ path: folderPath, name: name.trim() || null }),
            });
            if (!response.ok) {
              return { success: false, error: await getResponseError(response, 'Couldn\'t rename the folder.') };
            }
            const trimmed = name.trim().slice(0, 80).trim();
            set((state: PlayerState) => {
              const names = { ...state.libraryFolderNames };
              if (trimmed) names[folderPath] = trimmed;
              else delete names[folderPath];
              return { libraryFolderNames: names };
            });
            return { success: true };
          } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : 'Network error while renaming the folder.' };
          }
        },

        rescanLibrary: async (specificFolder?: string) => {
          const state = get();

          const foldersToScan = specificFolder ? [specificFolder] : state.libraryFolders;

          // Trigger scans sequentially with backoff
          for (const folderPath of foldersToScan) {
            let scanStarted = false;
            while (!scanStarted) {
              try {
                const authHeaders = get().getAuthHeader();
                const res = await fetch('/api/library/scan', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...authHeaders },
                  body: JSON.stringify({ path: folderPath })
                });
                
                if (res.status === 400) {
                  const errorData = await res.json();
                  if (errorData.error === 'Scan already in progress') {
                    // Wait if the backend is busy with another directory's scan
                    await new Promise(r => setTimeout(r, 1000));
                  } else {
                    console.error('Scan error:', errorData.error);
                    scanStarted = true; // other 400 error, skip
                  }
                } else if (!res.ok) {
                  console.error('Scan error:', res.statusText);
                  scanStarted = true; // other error, skip
                } else {
                  scanStarted = true; // Success
                }
              } catch (e) {
                console.error(`Failed to trigger scan for ${folderPath}`, e);
                scanStarted = true;
              }
            }
          }

          // Fetch the final library to reflect the new tracks
          try {
            const authHeaders = get().getAuthHeader();
            const fetchRes = await fetch('/api/library', { headers: authHeaders });
            if (fetchRes.ok) {
              const data = await fetchRes.json();
              
              const { mediaAccessToken, authToken, streamingQuality } = get();
              const token = mediaAccessToken || '';
              const quality = streamingQuality;

              const latestLibrary = data.tracks.map((t: TrackInfo) => hydrateServerTrack(t, token, quality));
              set({
                library: latestLibrary,
                 artists: data.artists || [] as ArtistInfo[],
                 albums: data.albums || [] as AlbumInfo[],
                genres: data.genres || []
              });
            }
          } catch (e) {
            console.error('Failed to fetch updated library', e);
          }
        },

        setPlaylist: async (playlist: TrackInfo[], startIndex: number = 0, source: QueueSource | null = null, options?: { keepOrder?: boolean }) => {
          // New entries in the order given (the order shuffle's display keeps);
          // shuffled, the start track first and the rest mixed behind it.
          const cloned = playlist.map((track) => cloneTrackForQueue(track));
          const shuffled = get().shuffle && !options?.keepOrder && cloned.length > 1;
          const queuePlaylist = shuffled ? shuffleFromStart(cloned, startIndex) : cloned;
          const start = shuffled ? 0 : startIndex;
          // To the device that plays: in the mixed order when shuffled, else as given.
          if (queuePlaylist[start] && routeToPlayingDevice(
            { type: 'load', tracks: shuffled ? queuePlaylist : playlist, startIndex: start },
            () => get().setPlaylist(playlist, startIndex, source, options),
          )) return;
          sessionMirror.notePlayIntent();
          set({ playlist: queuePlaylist, currentIndex: start, queueSource: source });
          persistContinuitySnapshot(true);
          if (queuePlaylist.length > 0 && start < queuePlaylist.length) {
            await get().playAtIndex(start);
          } else {
            get().stop();
          }
        },

        setLastOpenedAlbum: (album: LastOpenedAlbum | null) => set({ lastOpenedAlbum: album }),

        addTrackToPlaylist: (track: TrackInfo, options?: QueueMutationOptions) => get().addTracksToQueue([track], options),

        addTracksToQueue: (tracks: TrackInfo[], options?: QueueMutationOptions) => set((state: PlayerState) => {
          if (tracks.length === 0) return {};
          const snapshot = options?.undo ? state.playlist.map((item) => ({ ...item })) : null;
          const snapshotIndex = state.currentIndex;
          // Behind the tracks queued by hand, before the rest of the album or playlist, in order.
          const queueTracks: TrackInfo[] = tracks.map((track) => options?.atEnd
            ? cloneTrackForQueue(track)
            : { ...cloneTrackForQueue(track), queued: true, ...queuedByMe(state) });
          let nextPlaylist: TrackInfo[];
          if (state.shuffle && !options?.atEnd) {
            // Shuffled: each at a random place among the mixed tracks.
            nextPlaylist = insertShuffled(state.playlist, state.currentIndex, queueTracks);
            if (webSenderConnected()) {
              const mixed = nextPlaylist;
              // From the last one up, so the entry each goes before is already there.
              const placed = queueTracks.map((track) => mixed.indexOf(track)).sort((a, b) => b - a);
              void (async () => {
                for (const at of placed) {
                  const before = mixed[at + 1]?.queueEntryId;
                  if (before) await castManager.insertNextInQueue(mixed[at], before);
                  else await castManager.appendToQueue(mixed[at]);
                }
              })();
            }
          } else {
            const insertAt = options?.atEnd ? state.playlist.length : addToQueueIndex(state.playlist, state.currentIndex);
            nextPlaylist = [...state.playlist];
            nextPlaylist.splice(insertAt, 0, ...queueTracks);
            if (webSenderConnected()) {
              const before = insertAt >= state.playlist.length ? undefined : state.playlist[insertAt]?.queueEntryId;
              // One at a time, so the Cast queue keeps their order.
              void (async () => {
                for (const queueTrack of queueTracks) {
                  if (before) await castManager.insertNextInQueue(queueTrack, before);
                  else await castManager.appendToQueue(queueTrack);
                }
              })();
            }
          }
          prewarmNextFromState({ ...state, playlist: nextPlaylist });
          queueMicrotask(() => {
            persistContinuitySnapshot(true);
            if (options?.notify) {
              const first = queueTracks[0];
              const title = first.title || first.path.split(/[\\/]/).pop() || 'track';
              const message = options.message
                || (queueTracks.length === 1 ? `Added "${title}" to queue.` : `Added ${queueTracks.length} tracks to queue.`);
              get().addToast(message, 'success', options.undo && snapshot ? {
                actionLabel: 'Undo',
                onAction: () => get().restoreQueueSnapshot(snapshot, snapshotIndex),
                duration: 6500,
              } : undefined);
            }
          });
          return { playlist: nextPlaylist };
        }),

        playNext: (track: TrackInfo, options?: QueueMutationOptions) => set((state: PlayerState) => {
          const snapshot = options?.undo ? state.playlist.map((item) => ({ ...item })) : null;
          const snapshotIndex = state.currentIndex;
          const newPlaylist = [...state.playlist];
          // The top of the tracks queued by hand.
          const insertAt = state.currentIndex !== null ? state.currentIndex + 1 : newPlaylist.length;
          // Play next is never mixed by shuffle.
          const queueTrack = { ...cloneTrackForQueue(track), queued: true, playNext: true, ...queuedByMe(state) };
          newPlaylist.splice(insertAt, 0, queueTrack);
          if (webSenderConnected()) {
            void castManager.insertNextInQueue(queueTrack);
          }
          prewarmNextFromState({ ...state, playlist: newPlaylist });
          queueMicrotask(() => {
            persistContinuitySnapshot(true);
            if (options?.notify) {
              const title = queueTrack.title || queueTrack.path.split(/[\\/]/).pop() || 'track';
              get().addToast(options.message || `Will play "${title}" next.`, 'success', options.undo && snapshot ? {
                actionLabel: 'Undo',
                onAction: () => get().restoreQueueSnapshot(snapshot, snapshotIndex),
                duration: 6500,
              } : undefined);
            }
          });
          return { playlist: newPlaylist };
        }),

        // Global context menu
        contextMenu: null as { track: TrackInfo; x: number; y: number; playlistId?: string; playlistTrackIndex?: number; queueEntryId?: string } | null,
        openContextMenu: (track: TrackInfo, x: number, y: number, playlistId?: string, playlistTrackIndex?: number, queueEntryId?: string) => set({ contextMenu: { track, x, y, playlistId, playlistTrackIndex, queueEntryId } }),
        closeContextMenu: () => set({ contextMenu: null }),

        removeFromPlaylist: (index: number) => set((state: PlayerState) => {
          // The track that plays is not queued any more: Skip moves past it.
          if (index === state.currentIndex) return state;
          const newPlaylist = [...state.playlist];
          const [removed] = newPlaylist.splice(index, 1);

          let newIndex = state.currentIndex;
          if (state.currentIndex === index) {
            if (castManager.isConnected()) {
              newIndex = state.currentIndex;
            } else {
              playbackManager.stop();
              newIndex = null;
            }
          } else if (state.currentIndex !== null && index < state.currentIndex) {
            newIndex = state.currentIndex - 1;
          }
          if (webSenderConnected() && removed?.queueEntryId) {
            void castManager.removeFromQueue(removed.queueEntryId);
          }
          prewarmNextFromState({ ...state, playlist: newPlaylist, currentIndex: newIndex }, newIndex);
          queueMicrotask(() => persistContinuitySnapshot(true));
          return { playlist: newPlaylist, currentIndex: newIndex };
        }),

        moveInPlaylist: (fromIndex: number, toIndex: number) => set((state: PlayerState) => {
          const newPlaylist = [...state.playlist];
          const [moved] = newPlaylist.splice(fromIndex, 1);
          if (!moved) return state;
          newPlaylist.splice(toIndex, 0, moved);

          let newIndex = state.currentIndex;
          if (state.currentIndex !== null) {
            if (state.currentIndex === fromIndex) {
              newIndex = toIndex;
            } else {
              if (fromIndex < state.currentIndex && toIndex >= state.currentIndex) newIndex = state.currentIndex - 1;
              if (fromIndex > state.currentIndex && toIndex <= state.currentIndex) newIndex = state.currentIndex + 1;
            }
          }
          // Dragged into the tracks queued by hand, it is one of them; out of them, it isn't.
          const queued = queuedAfterMove(newPlaylist, newIndex, toIndex, !!moved.queued);
          if (queued !== !!moved.queued) {
            // Who queued it stays; dragged in, the user who dragged it did.
            const { queued: _wasQueued, queuedBy: _queuedBy, ...rest } = moved;
            newPlaylist[toIndex] = queued
              ? { ...rest, queued: true, ...(moved.queuedBy ? { queuedBy: moved.queuedBy } : queuedByMe(state)) }
              : rest;
          }
          if (webSenderConnected() && moved?.queueEntryId) {
            void castManager.moveQueueItem(moved.queueEntryId, toIndex);
          }

          prewarmNextFromState({ ...state, playlist: newPlaylist, currentIndex: newIndex }, newIndex);
          queueMicrotask(() => persistContinuitySnapshot(true));
          return { playlist: newPlaylist, currentIndex: newIndex };
        }),

        clearPlaylist: () => {
          playbackManager.stop();
          if (webSenderConnected()) {
            castManager.stop();
          }
          setPlaybackTimeState({ currentTime: 0, duration: 0 });
          set({
            playlist: [],
            currentIndex: null,
            queueSource: null,
            playbackState: 'stopped',
            isBuffering: false,
          });
          persistContinuitySnapshot(true);
        },

        restoreQueueSnapshot: (playlist: TrackInfo[], currentIndex: number | null) => {
          const restored = ensureQueueEntryIds(playlist.map((track) => ({ ...track }))).tracks;
          const boundedIndex = currentIndex !== null && restored[currentIndex] ? currentIndex : (restored.length ? 0 : null);
          set({
            playlist: restored,
            currentIndex: boundedIndex,
          });
          prewarmNextFromState({ ...get(), playlist: restored, currentIndex: boundedIndex }, boundedIndex);
          persistContinuitySnapshot(true);

          if (webSenderConnected() && boundedIndex !== null) {
            const { repeat } = get();
            void castManager.ensureQueuePlayback(
              restored.map((item) => ({
                queueEntryId: item.queueEntryId,
                url: item.url || '',
                rawUrl: item.rawUrl || '',
                title: item.title || 'Unknown Title',
                artist: item.artist || ((item.artists as string[])?.join(', ')) || 'Unknown Artist',
                artUrl: item.artUrl,
                album: item.album,
                format: item.format,
                duration: item.duration,
              })),
              boundedIndex,
              repeat
            );
            // A restored queue is an edit to the receiver window, not a skip.
            castManager.reconcileQueueEdits();
          }
        },

        // Playback Actions
        playAtIndex: async (index: number) => {
          pendingLocalStart = null;
          // Playing a track here makes this device the output again, even
          // after another device took over.
          sessionMirror.notePlayIntent();
          const { volume, repeat } = get();
          const normalized = ensureQueueEntryIds(get().playlist);
          const playlist = normalized.tracks;
          if (normalized.changed) {
            set({ playlist });
          }
          const track = playlist[index];
          if (!track) return;
          if (castManager.receiverFollowsSession()) {
            await playOnFollowingReceiver(index);
            return;
          }

          // Rebuild stream/raw/art URLs from the CURRENT media token rather than
          // trusting the persisted URL: the token may have rotated since the track
          // was queued (most visibly across an offline reload), in which case the
          // baked-in token fails auth — and because `url` is non-empty, the
          // fileHandle fallback below is skipped, so the track dies silently.
          // For server tracks (those with a base64 `path`) this also keeps the SW
          // cache key stable within a session. Local-only tracks (fileHandle, no
          // path) are left untouched.
          const { mediaAccessToken, authToken, streamingQuality } = get();
          const freshToken = mediaAccessToken || '';
          const freshQuality = streamingQuality;
          const playable: TrackInfo = track.path && freshToken
            ? { ...track, ...buildTrackUrls(track.id, track.path, freshToken, freshQuality, (track as any).artHash, track.artUrl) }
            : track;

          const generation = ++playGeneration;

          // Immediately set the DB-known duration so the UI doesn't flash "0:10"
          // while waiting for hls.js to parse the full manifest.
          setPlaybackTimeState({ currentTime: 0, duration: track.duration || 0 });
          set({ isBuffering: true, ...(castManager.isConnected() ? { currentIndex: index } : {}) });

          try {
            // The Cast device owns its volume. A track change must never raise it to the phone's level.
            if (!playbackManager.managesQueue || !castManager.isConnected()) playbackManager.setVolume(volume);

            if (webSenderConnected()) {
              await castManager.ensureQueuePlayback(
                playlist.map((item) => {
                  // Rebuild stream/art URLs from the CURRENT token, exactly like
                  // the local `playable` above. The cast path previously used
                  // item.url verbatim, so a queue built without hydration (e.g.
                  // artist radio when the in-memory library is empty) or with a
                  // since-rotated token cast empty/stale URLs — the device then
                  // couldn't load the new queue and kept playing the old one,
                  // while local playback self-healed. Keep them symmetric.
                  const rebuilt = item.path && freshToken
                    ? { ...item, ...buildTrackUrls(item.id, item.path, freshToken, freshQuality, (item as any).artHash, item.artUrl) }
                    : item;
                  return {
                    queueEntryId: item.queueEntryId,
                    url: rebuilt.url || '',
                    rawUrl: rebuilt.rawUrl || '',
                    title: item.title || 'Unknown Title',
                    artist: item.artist || ((item.artists as string[])?.join(', ')) || 'Unknown Artist',
                    artUrl: rebuilt.artUrl,
                    album: item.album,
                    format: item.format,
                    duration: item.duration,
                  };
                }),
                index,
                repeat
              );
            } else if (playable.url) {
              // Not casting: play locally — pass both HLS and raw URLs (rebuilt
              // with the current token above). Set loudness gain before playUrl so
              // a freshly-wired gain node initializes at the right value (no click).
              applyLoudnessForTrack(get, playable, generation);
              await playbackManager.playUrl(playable.url, playable.rawUrl || '', playable.title, playable.artist || ((playable.artists as string[])?.join(', ')), playable.artUrl, playable.album, playable.format, { playlist, index });
            } else if (track.fileHandle) {
               // Fallback for local file handles
               await playbackManager.playFile(track.fileHandle);
            }
            // A newer playAtIndex call has taken over — discard this result
            if (generation !== playGeneration) return;
            set({ currentIndex: index, isBuffering: get().castPlaybackStatus === 'starting', lastPlaybackActivityAt: Date.now(), _scrobbleStartAt: Date.now(), _scrobbleEligible: false });
            persistContinuitySnapshot(true);

            // Push to the rolling session history immediately so Infinity-mode
            // dedup (sent to API v1 recommendations) sees the track as soon as it starts.
            // The actual play-count is recorded later, once the listened
            // threshold is crossed (see onTimeUpdate → recordPlay).
            set((s: PlayerState) => ({ sessionHistoryTrackIds: [...s.sessionHistoryTrackIds, track.id].slice(-50) }));

            // "Now playing" to scrobble providers, unless the server counts this listen.
            if (!serverCountsListens(get())) sendNowPlaying(track);

            // Pre-fetch infinite track if bounds are reached
            get().ensureInfinityQueue();
            prewarmNextFromState(get(), index);
          } catch (e) {
            // A newer playAtIndex call has taken over — don't chain into nextTrack
            if (generation !== playGeneration) return;
            set({ isBuffering: false });
            console.error("Error playing track", e);
            if (!castManager.isConnected()) get().nextTrack();
          }
        },

        pause: () => {
          // Pause only reaches another device that was chosen: an idle
          // device has nothing to pause, so it never asks.
          if (routeToPlayingDevice({ type: 'pause' }, async () => undefined, { ask: false })) return;
          playbackManager.pause();
          persistContinuitySnapshot(true);
        },

        resume: async () => {
          // Signed out or expired: a media key must not start anything.
          if (!get().authToken) return;
          if (routeToPlayingDevice({ type: 'play' }, () => get().resume())) return;
          sessionMirror.notePlayIntent();
          const follow = get().sessionFollow;
          const pendingTrack = pendingLocalStart ? get().playlist[pendingLocalStart.index] : undefined;
          if (pendingLocalStart && follow && pendingTrack?.queueEntryId === follow.entryId) {
            // Following another device: continue from where it is now.
            pendingLocalStart = { ...pendingLocalStart, positionSeconds: followedPositionMs(follow, Date.now(), pendingTrack.duration) / 1000 };
          }
          if (pendingLocalStart && !castManager.isConnected()) {
            await startPendingLocal();
            return;
          }
          await playbackManager.resume();
          persistContinuitySnapshot(true);
        },

        continueLocallyAfterCast: async (index: number, positionSeconds: number, play: boolean) => {
          const track = get().playlist[index];
          if (!track || castManager.isConnected()) return;
          pendingLocalStart = { index, positionSeconds };
          playbackManager.pause();
          setPlaybackTimeState({ currentTime: positionSeconds, duration: track.duration || 0 });
          set({ currentIndex: index, playbackState: 'paused', isBuffering: false });
          persistContinuitySnapshot(true);
          if (play) await startPendingLocal();
        },

        adoptSessionQueue: (tracks: TrackInfo[] | null, index: number, positionSeconds: number) => {
          const state = get();
          if (state.playbackState === 'playing' || castManager.isConnected()) return;
          const playlist = tracks ?? state.playlist;
          if (!playlist[index]) return;
          pendingLocalStart = { index, positionSeconds };
          if (!tracks && state.currentIndex === index && state.playbackState === 'paused') return;
          set({
            ...(tracks ? { playlist: tracks, queueSource: null } : {}),
            currentIndex: index,
            playbackState: 'paused',
            isBuffering: false,
          });
          persistContinuitySnapshot(true);
        },

        adoptSessionSettings: (settings: { repeat: 'none' | 'all' | 'one'; shuffle: boolean; infinity: boolean }, options?: { reorder?: boolean }) => {
          const state = get();
          if (state.repeat === settings.repeat && state.shuffle === settings.shuffle && state.isInfinityMode === settings.infinity) return;
          set({ repeat: settings.repeat, shuffle: settings.shuffle, isInfinityMode: settings.infinity });
          // Shuffle switched on another device: the device that plays mixes its queue.
          if (options?.reorder && state.shuffle !== settings.shuffle) reorderForShuffle(settings.shuffle);
          if (state.repeat !== settings.repeat && webSenderConnected()) void castManager.setRepeatMode(settings.repeat);
          if (settings.infinity && !state.isInfinityMode && !isFollowingAnotherDevice(get())) void get().ensureInfinityQueue();
        },

        adoptSessionQueueAsOutput: (incoming: TrackInfo[], currentEntryId: string | null) => {
          const state = get();
          // The incoming queue says what is queued by hand when it knows (queued defined).
          const same = state.playlist.length === incoming.length
            && state.playlist.every((track, index) => track.queueEntryId === incoming[index].queueEntryId
              && (incoming[index].queued === undefined || (!!track.queued === incoming[index].queued && track.queuedBy === incoming[index].queuedBy)));
          if (same) return;
          const follows = castManager.receiverFollowsSession();
          // Keep what plays. It can't be removed from the queue, so it is gone
          // only when another device started something new: its load command
          // follows and starts it here. A following receiver moves on by itself.
          const playingId = state.currentIndex !== null ? state.playlist[state.currentIndex]?.queueEntryId : undefined;
          let index = incoming.findIndex((track) => track.queueEntryId === playingId);
          if (index < 0 && playingId && !follows) return;
          if (index < 0) index = incoming.findIndex((track) => track.queueEntryId === currentEntryId);
          // Infinity picks keep their look, and tracks queued by hand stay queued.
          const infinity = new Set(state.playlist.filter((track) => track.isInfinity).map((track) => track.queueEntryId));
          const queued = new Set(state.playlist.filter((track) => track.queued).map((track) => track.queueEntryId));
          // So do what only this device knows: Play next, and when each was added (shuffle's display).
          const local = new Map(state.playlist.map((track) => [track.queueEntryId, track]));
          const tracks = incoming.map((track) => {
            const mine = local.get(track.queueEntryId);
            let out = track;
            if (mine && (mine.addedSeq !== undefined || mine.playNext)) {
              out = { ...out, ...(mine.addedSeq !== undefined ? { addedSeq: mine.addedSeq } : {}), ...(mine.playNext ? { playNext: true } : {}) };
            }
            if (infinity.has(track.queueEntryId)) return { ...out, isInfinity: true };
            if (track.queued === undefined && queued.has(track.queueEntryId)) return { ...out, queued: true };
            return out;
          });
          const currentIndex = index >= 0 ? index : (tracks.length ? 0 : null);
          set({ playlist: tracks, currentIndex, queueSource: null });
          // A Cast receiver that does not follow the session gets the edit from here.
          if (webSenderConnected() && !follows) castManager.reconcileQueueEdits();
          prewarmNextFromState({ ...get(), playlist: tracks, currentIndex }, currentIndex);
          persistContinuitySnapshot(true);
        },

        setSessionFollow: (follow: FollowedOutput | null) => {
          if (get().sessionFollow === follow) return;
          // The remembered choice lasts while that device plays: another
          // device taking over, or playback there ending, forgets it.
          const keepTarget = !!follow && follow.outputId === get().remoteControlOutputId;
          // Showing a shared session, the device that plays it is always the
          // one controlled: there is no "Play where?" to choose it in, and
          // Play/Pause shows its state (Andreas, 2026-10-28: the guest's
          // button always showed paused, and only ever sent Play).
          const guestTarget = useListenTogetherStore.getState().openedSessionId
            ? (follow && !follow.silent ? follow.outputId : null)
            : undefined;
          if (!follow) pendingPlayWhere = null;
          const sameOutput = !!follow && follow.outputId === get().sessionFollow?.outputId;
          if (!sameOutput) remoteVolume.dispose();
          set({
            sessionFollow: follow,
            ...(follow ? {} : { playWherePrompt: null }),
            ...(guestTarget !== undefined ? { remoteControlOutputId: guestTarget } : keepTarget ? {} : { remoteControlOutputId: null }),
            ...(sameOutput ? {} : { remoteVolumeIntent: null }),
          });
          // Its report of a volume this device is still setting is an echo (VolumeGate).
          if (sameOutput && follow!.volume !== undefined) remoteVolume.receiverReports(follow!.volume);
        },

        playSessionQueue: async (tracks: TrackInfo[], index: number) => {
          if (!tracks[index]) return;
          // Not setPlaylist: that gives every entry a new ID, and these must
          // stay the session's so the mirror sees nothing to change.
          set({ playlist: tracks, currentIndex: index, queueSource: null });
          persistContinuitySnapshot(true);
          await get().playAtIndex(index);
        },

        resolvePlayWhere: async (choice: 'remote' | 'here' | null) => {
          const pending = pendingPlayWhere;
          pendingPlayWhere = null;
          const follow = get().sessionFollow;
          set({ playWherePrompt: null });
          castManager.logSyncEvent('ok', 'sync-play-where', `choice=${choice ?? 'dismissed'} output=${follow ? `${follow.kind}:${follow.name}${follow.silent ? ':silent' : ''}` : 'none'}`);
          if (!choice || !follow) return;
          // A device showing a shared session never plays it (the owner chooses where).
          if (choice === 'here' && useListenTogetherStore.getState().openedSessionId) return;
          if (choice === 'remote') {
            if (follow.silent) return;
            set({ remoteControlOutputId: follow.outputId });
            if (pending?.remote) await sendToPlayingDevice(pending.remote, follow);
            return;
          }
          set({ remoteControlOutputId: null });
          await runHere(pending?.local ?? (() => get().resume()));
        },

        openPlayWhere: () => {
          const follow = get().sessionFollow;
          if (!follow || useListenTogetherStore.getState().openedSessionId) return;
          pendingPlayWhere = { remote: null, local: () => get().resume() };
          set({ playWherePrompt: { outputName: follow.name } });
        },

        playQueueEntry: async (index: number) => {
          const track = get().playlist[index];
          if (!track) return;
          if (routeToPlayingDevice({ type: 'jump', track }, () => get().playQueueEntry(index))) return;
          await get().jumpInQueue(index);
        },

        jumpInQueue: async (index: number) => {
          const { playlist, currentIndex, shuffle } = get();
          if (!playlist[index]) return;
          if (!shuffle || currentIndex === null || index <= currentIndex + 1) {
            await get().playAtIndex(index);
            return;
          }
          const moved = bringUpNext(playlist, currentIndex, index);
          const entryId = playlist[index].queueEntryId;
          set({ playlist: moved.playlist });
          if (webSenderConnected() && entryId) void castManager.moveQueueItem(entryId, moved.index);
          await get().playAtIndex(moved.index);
        },

        seekTo: (seconds: number) => {
          if (routeToPlayingDevice({ type: 'seek', seconds }, async () => {
            await get().resume();
            playbackManager.seek(seconds);
          })) return;
          playbackManager.seek(seconds);
        },

        stop: () => {
          playbackManager.stop();
          setPlaybackTimeState({ currentTime: 0, duration: 0 });
          set({ currentIndex: null, playbackState: 'stopped' });
          persistContinuitySnapshot(true);
        },

        nextTrack: async (options?: NextTrackOptions) => {
          if (routeToPlayingDevice({ type: 'next' }, () => get().nextTrack(options))) return;
          const { playlist, currentIndex, shuffle } = get();
          if (playlist.length === 0) return;
          // Next on the last track: Infinity continues; without it (and without
          // repeat-all or shuffle) there is nothing next, and the UI disables
          // Next rather than ending playback. It used to wrap to track 1.
          if (!hasNextTrack(get())) return;

          // Telemetry: record a skip for the track we are leaving — but only if
          // we left before it crossed the "played" threshold. Past that point
          // the track is already counted as a play, so a skip would contradict it.
          if (currentIndex !== null && playlist[currentIndex] && !get()._scrobbleEligible && !serverCountsListens(get())) {
            get().recordSkip(playlist[currentIndex].id);
          }

          if (currentIndex !== null && currentIndex >= playlist.length - 1 && get().repeat !== 'all') {
            await get().fetchNextInfinityTrack(false); // only Infinity gets here
            return;
          }

          // The queue is the play order, shuffled or not (utils/shuffleQueue).
          let nextIndex = currentIndex !== null ? (currentIndex + 1) % playlist.length : 0;
          let order = playlist;
          if (shuffle && currentIndex !== null && nextIndex === 0 && playlist.length > 1) {
            // Repeat all, shuffled: everything again, mixed anew.
            order = reshuffleForRepeat(playlist, currentIndex);
            set({ playlist: order, currentIndex: order.indexOf(playlist[currentIndex]) });
            nextIndex = 0;
          }

          if (options?.notifyUpNext && order.length > 1) {
            const upcoming = order[nextIndex];
            if (upcoming) {
              const title = upcoming.title || upcoming.path.split(/[\\/]/).pop() || 'track';
              get().addToast(`Up next: ${title}`, 'info', { duration: 3200 });
            }
          }

          await get().playAtIndex(nextIndex);
        },

        prevTrack: async () => {
          if (routeToPlayingDevice({ type: 'previous' }, async () => {
            // Taking over with Previous, as on a playing device: more than
            // 3 s into the other device's track restarts it here.
            const { currentIndex, playlist, sessionFollow } = get();
            if (currentIndex !== null && playlist[currentIndex] && sessionFollow && followedPositionMs(sessionFollow, Date.now()) > 3000) {
              await get().playAtIndex(currentIndex);
              return;
            }
            setPlaybackCurrentTime(0);
            takeOverConfirmed = true;
            await get().prevTrack();
          })) return;
          const { playlist, currentIndex } = get();
          const { currentTime } = getPlaybackTimeSnapshot();
          if (playlist.length === 0) return;

          // If we are more than 3 seconds in, just restart the track
          if (currentTime > 3 && currentIndex !== null) {
            playbackManager.seek(0);
            setPlaybackCurrentTime(0);
            persistContinuitySnapshot(true);
            return;
          }

          let prevIndex = playlist.length - 1;
          if (currentIndex !== null) {
            prevIndex = (currentIndex - 1 + playlist.length) % playlist.length;
          }

          await get().playAtIndex(prevIndex);
        },

        setVolume: (v: number) => {
          const remote = selectRemoteVolumeTarget(get());
          if (remote) {
            const permissions = useListenTogetherStore.getState().openedSessionId
              ? useListenTogetherStore.getState().shared?.permissions : undefined;
            if (permissions && !permissions.includes('transport')) return;
            const level = Math.max(0, Math.min(1, v));
            set({ remoteVolumeIntent: level });
            remoteVolume.set(level);
            return;
          }
          playbackManager.setVolume(v);
          set({ volume: v });
        },

        nativeOutput: null,
        sleepTimerEndsAt: null,
        startSleepTimer: (minutes: number) => {
          // One timer at a time: a running one is cancelled first, never replaced.
          if (minutes > 0 && get().sleepTimerEndsAt) return;
          clearSleepTimers();
          if (!minutes || minutes <= 0) {
            playbackManager.setVolume(get().volume); // undo any in-progress fade
            set({ sleepTimerEndsAt: null });
            return;
          }
          const totalMs = minutes * 60000;
          set({ sleepTimerEndsAt: Date.now() + totalMs });
          if (playbackManager.managesQueue) {
            // Android barely runs a hidden page's timers, so the player keeps this one.
            playbackManager.setSleepTimer(Date.now() + totalMs, SLEEP_FADE_MS);
            return;
          }
          const fadeStartDelay = Math.max(0, totalMs - SLEEP_FADE_MS);
          sleepTimerTimeout = setTimeout(() => {
            const startVol = get().volume;
            const fadeStart = Date.now();
            sleepFadeInterval = setInterval(() => {
              const frac = Math.min(1, (Date.now() - fadeStart) / SLEEP_FADE_MS);
              playbackManager.setVolume(startVol * (1 - frac));
              if (frac >= 1) {
                clearSleepTimers();
                get().pause();
                playbackManager.setVolume(startVol); // restore for the next manual play
                set({ sleepTimerEndsAt: null });
                get().addToast('Sleep timer ended playback.', 'info');
              }
            }, 250);
          }, fadeStartDelay);
        },
        cancelSleepTimer: () => {
          clearSleepTimers();
          playbackManager.setSleepTimer(null, 0);
          playbackManager.setVolume(get().volume); // restore if cancelled mid-fade
          set({ sleepTimerEndsAt: null });
        },

        selectAudioOutput: async () => {
          const state = get();
          if (state.castConnected) {
            state.addToast('Disconnect Cast before choosing a local output.', 'info');
            return;
          }

          const output = await browserPlayer!.selectAudioOutputDevice(undefined);
          if (output.error) {
            state.addToast(output.error, 'error');
          } else if (output.active) {
            state.addToast(`Playing on ${output.label || 'selected output'}.`, 'success');
          } else {
            state.addToast('Using system default audio output.', 'info');
          }
        },

        setAudioOutputDevice: async (deviceId: string) => {
          const state = get();
          if (state.castConnected) {
            state.addToast('Disconnect Cast before choosing a local output.', 'info');
            return;
          }

          const output = deviceId
            ? await browserPlayer!.selectAudioOutputDevice(deviceId)
            : await browserPlayer!.clearAudioOutputDevice();
          if (output.error) {
            state.addToast(output.error, 'error');
          } else if (output.active) {
            state.addToast(`Playing on ${output.label || 'selected output'}.`, 'success');
          } else {
            state.addToast('Using system default audio output.', 'info');
          }
        },

        ensureAudioOutputAccess: async () => {
          // Denials/errors render inline in the Output settings tab — no toasts.
          await audioOutputManager.ensureDeviceAccess();
        },

        toggleShuffle: () => {
          const state = get();
          const on = !state.shuffle;
          set({ shuffle: on });
          // Following another device: the setting goes to the session, and the
          // device that plays mixes (or unmixes) its queue.
          if (isFollowingAnotherDevice(state)) return;
          reorderForShuffle(on);
        },

        cycleRepeat: () => set((state: PlayerState) => {
          const nextMode = state.repeat === 'none' ? 'all' : state.repeat === 'all' ? 'one' : 'none';
          if (webSenderConnected()) {
            void castManager.setRepeatMode(nextMode);
          }
          return { repeat: nextMode };
        }),

        setCastConnected: (connected: boolean) => set({ castConnected: connected }),

        syncTimeUpdate: (time: number) => setPlaybackCurrentTime(time),
        syncDuration: (duration: number) => setPlaybackDuration(duration),
        syncPlaybackState: (state: PlaybackState) => set({ playbackState: state }),
        recordPlaybackTelemetry: (telemetry: Partial<PlaybackTelemetry>) => set((state: PlayerState) => ({
          playbackTelemetry: {
            ...state.playbackTelemetry,
            ...telemetry,
            lastUpdatedAt: Date.now(),
          },
        })),
        
        setLastFmApiKey: (key: string) => set({ lastFmApiKey: key }),
        setLastFmPlan: (plan, checkedAt) => set(state => ({
            lastFmPlan: plan, lastFmPlanCheckedAt: checkedAt, hasLastFmKey: lastFmProFeaturesOn(plan),
            hasPopularTracks: popularTracksAvailable(state.metadataProviderPriority, plan),
        })),
        setLastFmSharedSecret: (secret: string) => set({ lastFmSharedSecret: secret }),
        setLastFmScrobbleEnabled: (enabled: boolean) => set({ lastFmScrobbleEnabled: enabled }),
        setLastFmConnected: (connected: boolean) => set({ lastFmConnected: connected }),
        setLastFmUsername: (username: string) => set({ lastFmUsername: username }),
        setListenBrainzScrobbleEnabled: (enabled: boolean) => set({ listenBrainzScrobbleEnabled: enabled }),
        setListenBrainzConnected: (connected: boolean) => set({ listenBrainzConnected: connected }),
        setListenBrainzUsername: (username: string) => set({ listenBrainzUsername: username }),
        setSubsonicProviderScrobbleEnabled: (enabled: boolean) => set({ subsonicProviderScrobbleEnabled: enabled }),
        setSubsonicProviderLoveSyncEnabled: (enabled: boolean) => set({ subsonicProviderLoveSyncEnabled: enabled }),
        setGeniusApiKey: (key: string) => set({ geniusApiKey: key }),
        setMusicBrainzEnabled: (enabled: boolean) => set({ musicBrainzEnabled: enabled }),
        setMusicBrainzClientId: (id: string) => set({ musicBrainzClientId: id }),
        setMusicBrainzClientSecret: (secret: string) => set({ musicBrainzClientSecret: secret }),
        setMusicBrainzConnected: (connected: boolean) => set({ musicBrainzConnected: connected }),
        setMusicBrainzRedirectUri: (uri: string) => set({ musicBrainzRedirectUri: uri }),
        setLlmConnected: (connected: boolean) => set({ llmConnected: connected }),

        recordPlay: (trackId: string, positionMs?: number) => {
          // Backend play-count telemetry, and the scrobble the server sends
          // from it. Fired once a track crosses the configured "played"
          // threshold (see onTimeUpdate). The rolling session history is
          // pushed separately at playback start so Infinity-mode dedup
          // doesn't have to wait for the threshold.
          reportPlayback(get().getAuthHeader(), trackId, 'played', positionMs);
        },

        recordSkip: (trackId: string) => {
          // Fire-and-forget telemetry to backend
          reportPlayback(get().getAuthHeader(), trackId, 'skipped');
        },

        toasts: [],
        addToast: (message: string, type: ToastType, options?: { actionLabel?: string; onAction?: () => void; duration?: number }) => {
          const id = Date.now();
          set((state: PlayerState) => ({
            toasts: [...state.toasts, {
              id,
              message,
              type,
              duration: options?.duration,
              actionLabel: options?.actionLabel,
              onAction: options?.onAction,
            }]
          }));
        },
        removeToast: (id: number) => {
          set((state: PlayerState) => ({
            toasts: state.toasts.filter(t => t.id !== id)
          }));
        },

        pendingUpdate: false,
        setPendingUpdate: (val: boolean) => {
          set({ pendingUpdate: val } as Partial<PlayerState>);
        },

        autoplayBlocked: false,
        setAutoplayBlocked: (val: boolean) => {
          set({ autoplayBlocked: val } as Partial<PlayerState>);
        },
      };
    },
    {
      name: "player-store",
      storage: changedStorage<Partial<PlayerState>>(),
      // Only persist lightweight user settings, NOT the library.
      // The library is always fetched fresh from the server on boot.
      merge: (persisted, current) => restorePersistedPlayerState(persisted, current),
      partialize: (state: PlayerState) => ({
        volume: state.volume,
        shuffle: state.shuffle,
        repeat: state.repeat,
        theme: state.theme,
        reducedMotion: state.reducedMotion,
        mobileVideoBackgrounds: state.mobileVideoBackgrounds,
        lastFmApiKey: state.lastFmApiKey,
        lastFmScrobbleEnabled: state.lastFmScrobbleEnabled,
        lastFmConnected: state.lastFmConnected,
        lastFmUsername: state.lastFmUsername,
        listenBrainzScrobbleEnabled: state.listenBrainzScrobbleEnabled,
        listenBrainzConnected: state.listenBrainzConnected,
        listenBrainzUsername: state.listenBrainzUsername,
        subsonicProviderScrobbleEnabled: state.subsonicProviderScrobbleEnabled,
        subsonicProviderLoveSyncEnabled: state.subsonicProviderLoveSyncEnabled,
        geniusApiKey: state.geniusApiKey,
        musicBrainzEnabled: state.musicBrainzEnabled,
        musicBrainzClientId: state.musicBrainzClientId,
        musicBrainzClientSecret: state.musicBrainzClientSecret,
        musicBrainzConnected: state.musicBrainzConnected,
        musicBrainzRedirectUri: state.musicBrainzRedirectUri,
        llmConnected: state.llmConnected,
        metadataProviderPriority: state.metadataProviderPriority,
        rememberDevice: state.rememberDevice,
        // Without "Remember me on this device", auth stays out of localStorage —
        // the session lives in sessionStorage instead (see utils/sessionAuth.ts).
        ...(state.rememberDevice ? {
          authToken: state.authToken,
          mediaAccessToken: state.mediaAccessToken,
          sseAccessToken: state.sseAccessToken,
          currentUser: state.currentUser,
        } : {}),
        streamingQuality: state.streamingQuality,
        playbackDebugLogging: state.playbackDebugLogging,
        castDebugLogging: state.castDebugLogging,
        playbackSyncMode: state.playbackSyncMode,
        playbackSyncUserEnabled: state.playbackSyncUserEnabled,
        // Survives a reload; the follower forgets it once that device stops.
        remoteControlOutputId: state.remoteControlOutputId,
        prebufferPolicy: state.prebufferPolicy,
        originalOnAuto: state.originalOnAuto,
        // Persisted locally too (though server-synced) so normalization applies
        // instantly on reload, before loadSettings round-trips.
        loudnessNormEnabled: state.loudnessNormEnabled,
        loudnessTargetLufs: state.loudnessTargetLufs,
        loudnessPreampDb: state.loudnessPreampDb,
        loudnessMode: state.loudnessMode,
        audioOutputDeviceId: state.audioOutputDeviceId,
        audioOutputDeviceLabel: state.audioOutputDeviceLabel,
        // Persist playlist and stable playback state; resume position is handled by the throttled continuity snapshot.
        playlist: state.playlist ? keptQueue(state.playlist) : [],
        currentIndex: state.currentIndex,
        queueSource: state.queueSource,
        resumeStalenessDays: state.resumeStalenessDays,
        lastPlaybackActivityAt: state.lastPlaybackActivityAt,
        lastOpenedAlbum: state.lastOpenedAlbum,
        playbackState: state.playbackState,
      }),
      onRehydrateStorage: () => (state) => {
        setPlaybackDebugLogging(state?.playbackDebugLogging === true);
        castManager.setDiagnosticsVerbose(state?.castDebugLogging === true);
        // A freshly-loaded page has no audio playing — the persisted 'playing'
        // state would otherwise show a zombie play/pause UI and make
        // restoreFromContinuitySnapshot() bail (it skips when state is already
        // 'playing'). Coerce to 'paused'; restore then loads + seeks the track
        // so the next gesture resumes from the saved position, not 0:00.
        if (state && state.playbackState === 'playing') {
          state.playbackState = 'paused';
        }
        // Queues saved before entry IDs became UUIDs get UUIDs now, unless a
        // Cast session may still be rejoined: its receiver matches its window
        // by the old IDs. Such a queue keeps them until it is next replaced.
        if (state && state.playlist.length > 0 && !castManager.hasStoredSession()) {
          const { tracks, changed } = rekeyLegacyQueueEntryIds(state.playlist);
          if (changed) state.playlist = tracks;
        }
        // Session-only sign-in: localStorage holds no tokens, but a same-tab
        // refresh should keep the session — restore it from sessionStorage.
        if (state && !state.authToken) {
          const sessionAuth = readSessionAuth();
          if (sessionAuth) {
            state.authToken = sessionAuth.authToken;
            state.mediaAccessToken = sessionAuth.mediaAccessToken;
            state.sseAccessToken = sessionAuth.sseAccessToken;
            state.currentUser = sessionAuth.currentUser;
          }
        }
        // The login token never goes in a URL (urlTokens.ts): such a stored
        // sign-in signs in again.
        if (state && storedSignInLacksUrlTokens(state)) {
          state.authToken = null;
          state.mediaAccessToken = null;
          state.sseAccessToken = null;
          state.currentUser = null;
        }
      },
    }
  )
);

// Keep edits made before the settings GET resolves distinguishable from the
// persisted starting values, including on a session-only sign-in.
savedSettings = settingsBaseline(usePlayerStore.getState());
usePlayerStore.subscribe((state, previous) => {
  if (state.authToken !== previous.authToken) savedSettings = settingsBaseline(state);
});

// Follow OS light/dark changes live while the theme preference is 'system'.
// Attached once at module scope; setTheme re-resolves against matchMedia.
if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    const state = usePlayerStore.getState();
    if (state.theme === 'system') {
      state.setTheme('system');
    }
  });
}
