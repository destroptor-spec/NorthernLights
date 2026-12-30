import type {
  AlbumSummary,
  ArtistSummary,
  NorsonaClient,
  Genre,
  NextRecommendationRequest,
  PlaybackDescriptor,
  PlaybackSession,
  PlaybackSessionPatch,
  Playlist,
  PlaylistSummary,
  Track,
} from '../../shared/api/v1';
import type { TrackInfo } from '../utils/fileSystem';

const CLIENT_ID_STORAGE_KEY = 'aurora.listenerClientId';

type DataEnvelope<T> = { data: T; meta: { requestId: string } };
export type PageEnvelope<T> = DataEnvelope<T> & { page: { nextCursor: string | null } };

export class NorsonaApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly requestId?: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export { createUuid } from '../utils/uuid';

function createClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `web-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function getNorsonaClientId(): string {
  if (typeof window === 'undefined') return 'web:ssr';
  const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
  if (existing) return existing;
  const created = createClientId();
  window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
  return created;
}

export async function norsonaApiRequest<T>(
  path: string,
  authHeaders: Record<string, string>,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    ...init,
    headers: {
      'X-Norsona-Client-Id': getNorsonaClientId(),
      'X-Norsona-Client-Name': 'Norsona Web',
      ...authHeaders,
      ...init.headers,
    },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new NorsonaApiError(
      payload?.error?.message || `Norsona API request failed (${response.status}).`,
      response.status,
      payload?.error?.code || 'REQUEST_FAILED',
      payload?.error?.requestId || response.headers.get('X-Request-Id') || undefined,
      payload?.error?.details,
    );
  }
  if (payload && typeof payload === 'object' && 'data' in payload) {
    return (payload as DataEnvelope<T>).data;
  }
  return undefined as T;
}

export async function norsonaApiPage<T>(
  path: string,
  authHeaders: Record<string, string>,
  signal?: AbortSignal,
  priority?: RequestPriority,
): Promise<PageEnvelope<T>> {
  const response = await fetch(`/api/v1${path}`, {
    headers: {
      'X-Norsona-Client-Id': getNorsonaClientId(),
      'X-Norsona-Client-Name': 'Norsona Web',
      ...authHeaders,
    },
    signal,
    priority,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new NorsonaApiError(
      payload?.error?.message || `Norsona API request failed (${response.status}).`,
      response.status,
      payload?.error?.code || 'REQUEST_FAILED',
      payload?.error?.requestId || response.headers.get('X-Request-Id') || undefined,
    );
  }
  return payload as PageEnvelope<T>;
}

export async function norsonaApiAllPages<T>(
  path: string,
  authHeaders: Record<string, string>,
  signal?: AbortSignal,
  onPage?: (items: readonly T[], complete: boolean) => void,
): Promise<T[]> {
  const values: T[] = [];
  let cursor: string | null = null;
  do {
    signal?.throwIfAborted();
    const separator = path.includes('?') ? '&' : '?';
    const pageResult: PageEnvelope<T[]> = await norsonaApiPage<T[]>(
      `${path}${separator}limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      authHeaders,
      signal,
      typeof location !== 'undefined' && location.pathname === `/library${path}` && !cursor ? 'auto' : 'low',
    );
    signal?.throwIfAborted();
    values.push(...pageResult.data);
    cursor = pageResult.page.nextCursor;
    onPage?.(pageResult.data, !cursor);
  } while (cursor);
  return values;
}

export function fetchNextRecommendation(authHeaders: Record<string, string>, input: NextRecommendationRequest): Promise<Track | null> {
  return norsonaApiRequest<Track | null>('/recommendations/next', authHeaders, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/** An artwork link as the page loads it; the same link for the same image everywhere, so the browser keeps one copy. */
export function toArtworkSrc(artworkUrl: string, mediaToken: string): string {
  const url = mediaToken ? `${artworkUrl}${artworkUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(mediaToken)}` : artworkUrl;
  return typeof window === 'undefined' ? url : new URL(url, window.location.origin).toString();
}

export function toLegacyTrack(track: Track, mediaToken: string, quality: string): TrackInfo {
  const token = encodeURIComponent(mediaToken);
  const tokenQuery = token ? `&token=${token}` : '';
  const absolute = (url: string) => typeof window === 'undefined' ? url : new URL(url, window.location.origin).toString();
  return {
    id: track.id,
    path: `api-v1:${track.id}`,
    title: track.title,
    artist: track.artist,
    albumArtist: track.albumArtist || undefined,
    artists: track.artists,
    album: track.album,
    genre: track.genre || undefined,
    canonicalGenre: track.genre || undefined,
    genres: track.genres,
    duration: track.durationSeconds || undefined,
    playCount: track.playCount,
    trackNumber: track.trackNumber || undefined,
    discNumber: track.discNumber || undefined,
    year: track.year || undefined,
    releaseType: track.releaseType || undefined,
    isCompilation: track.compilation,
    bitrate: track.bitrate || undefined,
    format: track.format || undefined,
    lossless: track.lossless,
    explicit: track.explicit ?? undefined,
    artistId: track.artistId || undefined,
    albumId: track.albumId || undefined,
    genreId: track.genreId || undefined,
    isLoved: track.loved,
    mbRecordingId: track.musicBrainz.recordingId || undefined,
    mbTrackId: track.musicBrainz.trackId || undefined,
    mbAlbumId: track.musicBrainz.albumId || undefined,
    mbArtistId: track.musicBrainz.artistId || undefined,
    mbAlbumArtistId: track.musicBrainz.albumArtistId || undefined,
    mbReleaseGroupId: track.musicBrainz.releaseGroupId || undefined,
    mbWorkId: track.musicBrainz.workId || undefined,
    url: absolute(`/api/stream/${encodeURIComponent(track.id)}/playlist.m3u8?quality=${encodeURIComponent(quality)}${tokenQuery}`),
    rawUrl: absolute(`/api/v1/media/tracks/${encodeURIComponent(track.id)}${token ? `?token=${token}` : ''}`),
    artUrl: track.artworkUrl ? toArtworkSrc(track.artworkUrl, mediaToken) : undefined,
  };
}

export function toLegacyPlaylist(playlist: Playlist, mediaToken: string, quality: string) {
  return {
    ...playlist,
    tracks: playlist.tracks.map((entry) => ({
      ...toLegacyTrack(entry.track, mediaToken, quality),
      playlistAddedAt: entry.addedAt ? new Date(entry.addedAt).getTime() : undefined,
    })),
  };
}

export type { AlbumSummary, ArtistSummary, NorsonaClient, Genre, PlaybackDescriptor, PlaybackSession, PlaybackSessionPatch, Playlist, PlaylistSummary, Track };

/** Signed links (each opens its one image) for artwork IDs held unsigned. */
export function signArtworkLinks(authHeaders: Record<string, string>, ids: string[]): Promise<{ links: Record<string, string> }> {
  return norsonaApiRequest('/artwork/links', authHeaders, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
}

/** A short-lived scoped token (never a session) for a transport that cannot send headers. */
export function mintScopedToken(authHeaders: Record<string, string>, scope: 'media' | 'sse', expiresIn: '5m' | '15m' | '1h' | '12h' = '15m'): Promise<{ token: string; expiresAt: string }> {
  return norsonaApiRequest('/auth/scoped-token', authHeaders, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope, expiresIn }),
  });
}
