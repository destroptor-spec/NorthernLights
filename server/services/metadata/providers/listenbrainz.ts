import { listenBrainzThrottle, fetchWithRetry } from '../rateLimiter';
import { ProviderError, RateLimitError, messageWithCause } from '../errors';

const LB_POPULARITY_URL = 'https://api.listenbrainz.org/1/popularity/recording';
const LB_ARTIST_POPULARITY_URL = 'https://api.listenbrainz.org/1/popularity/artist';
/** ListenBrainz answers at most this many recordings per request. */
export const LB_POPULARITY_BATCH = 1000;

export interface RecordingPopularity {
  recordingMbid: string;
  /** Null when ListenBrainz has no listens for the recording. */
  listens: number | null;
  listeners: number | null;
}

const count = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};

/**
 * Listen and listener counts across all ListenBrainz users for MusicBrainz
 * recordings (POST /1/popularity/recording, no token needed, ≤1000 a call).
 */
export async function lbRecordingPopularity(recordingMbids: string[]): Promise<RecordingPopularity[]> {
  if (recordingMbids.length === 0) return [];
  if (recordingMbids.length > LB_POPULARITY_BATCH) throw new Error(`At most ${LB_POPULARITY_BATCH} recordings per call`);
  return listenBrainzThrottle.run(async () => {
    const res = await fetchWithRetry(LB_POPULARITY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'NorsonaMediaServer/1.0' },
      body: JSON.stringify({ recording_mbids: recordingMbids }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429) throw new RateLimitError('listenbrainz', Number(res.headers.get('X-RateLimit-Reset-In')) || undefined);
    const json: any = await res.json().catch(() => null);
    if (!res.ok) throw new ProviderError('listenbrainz', json?.error || `HTTP ${res.status}`, res.status);
    if (!Array.isArray(json)) throw new ProviderError('listenbrainz', 'Unexpected response');
    return json
      .filter((row: any) => typeof row?.recording_mbid === 'string')
      .map((row: any): RecordingPopularity => ({
        recordingMbid: row.recording_mbid.toLowerCase(),
        listens: count(row.total_listen_count),
        listeners: count(row.total_user_count),
      }));
  }).catch((err: any) => {
    if (err instanceof RateLimitError || err instanceof ProviderError) throw err;
    throw new ProviderError('listenbrainz', messageWithCause(err));
  });
}

export interface ArtistPopularity {
  artistMbid: string;
  listens: number | null;
  /** ListenBrainz users who listened to the artist. */
  listeners: number | null;
}

/**
 * Listen and listener counts across all ListenBrainz users for MusicBrainz
 * artists (POST /1/popularity/artist, no token needed, ≤1000 a call).
 */
export async function lbArtistPopularity(artistMbids: string[]): Promise<ArtistPopularity[]> {
  if (artistMbids.length === 0) return [];
  if (artistMbids.length > LB_POPULARITY_BATCH) throw new Error(`At most ${LB_POPULARITY_BATCH} artists per call`);
  return listenBrainzThrottle.run(async () => {
    const res = await fetchWithRetry(LB_ARTIST_POPULARITY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'NorsonaMediaServer/1.0' },
      body: JSON.stringify({ artist_mbids: artistMbids }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429) throw new RateLimitError('listenbrainz', Number(res.headers.get('X-RateLimit-Reset-In')) || undefined);
    const json: any = await res.json().catch(() => null);
    if (!res.ok) throw new ProviderError('listenbrainz', json?.error || `HTTP ${res.status}`, res.status);
    if (!Array.isArray(json)) throw new ProviderError('listenbrainz', 'Unexpected response');
    return json
      .filter((row: any) => typeof row?.artist_mbid === 'string')
      .map((row: any): ArtistPopularity => ({
        artistMbid: row.artist_mbid.toLowerCase(),
        listens: count(row.total_listen_count),
        listeners: count(row.total_user_count),
      }));
  }).catch((err: any) => {
    if (err instanceof RateLimitError || err instanceof ProviderError) throw err;
    throw new ProviderError('listenbrainz', messageWithCause(err));
  });
}
