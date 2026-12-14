import { initDB } from '../database';
import { getArtistTopTracks, type ArtistTopTrack } from './metadata';
import { getMetadataProviderPriority } from './metadata/providerPriority';
import { lastFmProFeaturesAvailable } from './lastfmPlan.service';
import { lbRecordingPopularity, LB_POPULARITY_BATCH } from './metadata/providers/listenbrainz';
import { normalizePopularTitle, normalizePopularTitleLoose } from '../../shared/popularTitle';
import { getLabelPopularCandidates, type LabelFilter } from '../database/labels';

/**
 * "Popular in your library" on an artist page: the artist's songs in the
 * library, most listened first, from the providers on the admin's "Popular
 * tracks" list in order (Settings → Metadata → Overview).
 *
 * - Last.fm: the artist's top tracks by name; needs Last.fm Pro on the API
 *   key owner's account (lastfmPlan.service). Skipped when none of its songs
 *   is in the library.
 * - ListenBrainz: listen counts for the MusicBrainz recording ids in the
 *   artist's files (no key), cached per recording for 30 days.
 */

export type PopularTracksSource = 'lastfm' | 'listenbrainz';
export interface PopularTracks { source: PopularTracksSource | null; tracks: ArtistTopTrack[] }

const LB_FRESH_MS = 30 * 24 * 3_600_000;
/** Library tracks looked at per artist: one ListenBrainz request at most. */
const LB_MAX_RECORDINGS = LB_POPULARITY_BATCH;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LibraryTrack { title: string; recordingMbid: string | null }

const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * The artist's songs in the library, as the artist page lists them: their own
 * tracks and the ones whose credits name them.
 */
export async function artistLibraryTracks(name: string, artistId?: string | null): Promise<LibraryTrack[]> {
  const db = await initDB();
  const id = artistId && UUID_RE.test(artistId) ? artistId : null;
  // Two halves so each uses its index (artist_id; the credit string's trigrams):
  // an OR across them scans every track (94 ms vs 9 ms on prod's 34k tracks).
  const { rows } = await db.query<{ title: string | null; mb_recording_id: string | null }>(`
    WITH artist AS (
      SELECT a.id FROM artists a
       WHERE ($1::uuid IS NOT NULL AND a.id = $1::uuid)
          OR ($1::uuid IS NULL AND lower(a.name) = lower($2)))
    SELECT t.title, t.mb_recording_id FROM tracks t WHERE t.artist_id IN (SELECT id FROM artist)
    UNION
    SELECT t.title, t.mb_recording_id FROM tracks t
     WHERE t.artist ILIKE $3 AND t.artists ILIKE '%' || to_json($2::text)::text || '%'
    LIMIT 5000`,
  [id, name, `%${likeEscape(name)}%`]);
  return rows
    .filter((row) => row.title?.trim())
    .map((row) => ({
      title: row.title!.trim(),
      recordingMbid: row.mb_recording_id && UUID_RE.test(row.mb_recording_id.trim()) ? row.mb_recording_id.trim().toLowerCase() : null,
    }));
}

/**
 * Counts for these recordings: stored ones younger than 30 days, the rest
 * from ListenBrainz, at most `maxFetch` of them (one request per 1,000).
 */
async function recordingCounts(mbids: string[], maxFetch = LB_POPULARITY_BATCH): Promise<Map<string, { listens: number | null; listeners: number | null }>> {
  const db = await initDB();
  const counts = new Map<string, { listens: number | null; listeners: number | null }>();
  if (mbids.length === 0) return counts;
  const { rows } = await db.query<{ recording_mbid: string; listens: string | null; listeners: number | null; fresh: boolean }>(
    `SELECT recording_mbid, listens, listeners, fetched_at > NOW() - make_interval(secs => $2) AS fresh
       FROM recording_popularity WHERE recording_mbid = ANY($1::text[])`,
    [mbids, LB_FRESH_MS / 1000],
  );
  const stale: string[] = [];
  const known = new Set<string>();
  for (const row of rows) {
    known.add(row.recording_mbid);
    counts.set(row.recording_mbid, { listens: row.listens === null ? null : Number(row.listens), listeners: row.listeners });
    if (!row.fresh) stale.push(row.recording_mbid);
  }
  const missing = [...mbids.filter((mbid) => !known.has(mbid)), ...stale].slice(0, maxFetch);
  for (let offset = 0; offset < missing.length; offset += LB_POPULARITY_BATCH) {
    const batch = missing.slice(offset, offset + LB_POPULARITY_BATCH);
    try {
      const fetched = await lbRecordingPopularity(batch);
      const byMbid = new Map(fetched.map((row) => [row.recordingMbid, row]));
      const values = batch.map((mbid) => byMbid.get(mbid) ?? { recordingMbid: mbid, listens: null, listeners: null });
      for (const row of values) counts.set(row.recordingMbid, { listens: row.listens, listeners: row.listeners });
      await db.query(`
        INSERT INTO recording_popularity (recording_mbid, listens, listeners, fetched_at)
        SELECT v.recording_mbid, v.listens, v.listeners, NOW()
          FROM unnest($1::text[], $2::bigint[], $3::int[]) AS v(recording_mbid, listens, listeners)
        ON CONFLICT (recording_mbid) DO UPDATE
          SET listens = EXCLUDED.listens, listeners = EXCLUDED.listeners, fetched_at = EXCLUDED.fetched_at`,
      [values.map((v) => v.recordingMbid), values.map((v) => v.listens), values.map((v) => v.listeners)]);
    } catch (err) {
      // Stale counts are better than none; without any, the caller tries the next provider.
      if (counts.size === 0) throw err;
      break;
    }
  }
  return counts;
}

/**
 * The artist's library songs ranked by ListenBrainz listens: one entry per
 * song (the recording with the most listens), songs without listens left out.
 */
export async function listenBrainzPopularTracks(library: LibraryTrack[], limit: number): Promise<ArtistTopTrack[]> {
  const mbids = [...new Set(library.map((t) => t.recordingMbid).filter((m): m is string => !!m))].slice(0, LB_MAX_RECORDINGS);
  const counts = await recordingCounts(mbids);
  const bySong = new Map<string, { title: string; listens: number; listeners: number | null; mbid: string }>();
  for (const track of library) {
    if (!track.recordingMbid) continue;
    const count = counts.get(track.recordingMbid);
    if (!count?.listens) continue;
    const key = normalizePopularTitle(track.title);
    if (!key) continue;
    const best = bySong.get(key);
    if (!best || count.listens > best.listens) {
      bySong.set(key, { title: track.title, listens: count.listens, listeners: count.listeners, mbid: track.recordingMbid });
    }
  }
  return [...bySong.values()]
    .sort((a, b) => b.listens - a.listens || (b.listeners ?? 0) - (a.listeners ?? 0) || a.title.localeCompare(b.title))
    .slice(0, limit)
    .map((song) => ({
      name: song.title,
      playcount: String(song.listens),
      listeners: song.listeners === null ? undefined : String(song.listeners),
      mbid: song.mbid,
    }));
}

/** Whether any of Last.fm's songs is in the library (the artist page shows only those). */
function overlapsLibrary(tracks: ArtistTopTrack[], library: LibraryTrack[]): boolean {
  const titles = new Set<string>();
  for (const track of library) {
    titles.add(normalizePopularTitle(track.title));
    titles.add(normalizePopularTitleLoose(track.title));
  }
  return tracks.some((track) => titles.has(normalizePopularTitle(track.name)));
}

export async function getPopularTracks(name: string, options: { artistId?: string | null; limit?: number } = {}): Promise<PopularTracks> {
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 25)));
  const order = (await getMetadataProviderPriority()).popularTracks;
  let library: LibraryTrack[] | null = null;
  const libraryTracks = async () => (library ??= await artistLibraryTracks(name, options.artistId));
  let failure: unknown = null;

  for (const provider of order) {
    try {
      if (provider === 'lastfm') {
        if (!(await lastFmProFeaturesAvailable())) continue;
        const tracks = await getArtistTopTracks(name, limit);
        if (tracks.length && overlapsLibrary(tracks, await libraryTracks())) return { source: 'lastfm', tracks };
      } else if (provider === 'listenbrainz') {
        const tracks = await listenBrainzPopularTracks(await libraryTracks(), limit);
        if (tracks.length) return { source: 'listenbrainz', tracks };
      }
    } catch (err) {
      failure ??= err;
    }
  }
  // Every provider failed: report it (the route answers quietly for rate limits).
  if (failure) throw failure;
  return { source: null, tracks: [] };
}

/** Recordings looked at per label: three ListenBrainz requests at most, the first time. */
const LABEL_MAX_RECORDINGS = 3 * LB_POPULARITY_BATCH;

export interface LabelPopularTrack { trackId: string; listens: number; listeners: number | null }
export interface LabelPopularTracks { source: PopularTracksSource | null; tracks: LabelPopularTrack[] }

/**
 * "Popular in your library" on a label page: the label's songs ranked by
 * ListenBrainz listens, when ListenBrainz is on the admin's "Popular tracks"
 * list. One entry per song (performer and title), shown in the version the
 * label released first. Last.fm has no label charts (its same-name "artist"
 * is a channel or a namesake), so it is never asked for labels; with only
 * Last.fm on the list the section stays empty, as on an artist page without data.
 */
export async function getLabelPopularTracks(labelId: string, options: { limit?: number; filter?: LabelFilter | null } = {}): Promise<LabelPopularTracks> {
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 10)));
  const order = (await getMetadataProviderPriority()).popularTracks;
  if (!order.includes('listenbrainz')) return { source: null, tracks: [] };

  const candidates = await getLabelPopularCandidates(labelId, LABEL_MAX_RECORDINGS * 2, options.filter);
  const mbids = [...new Set(candidates.map((t) => t.recordingMbid).filter((m): m is string => !!m))].slice(0, LABEL_MAX_RECORDINGS);
  if (mbids.length === 0) return { source: null, tracks: [] };
  const counts = await recordingCounts(mbids, LABEL_MAX_RECORDINGS);

  const bySong = new Map<string, LabelPopularTrack & { title: string }>();
  for (const track of candidates) {
    if (!track.recordingMbid) continue;
    const count = counts.get(track.recordingMbid);
    if (!count?.listens) continue;
    const key = `${track.artistId ?? ''}|${normalizePopularTitle(track.title)}`;
    const best = bySong.get(key);
    // Candidates come preferred version first: only more listens replace it.
    if (!best || count.listens > best.listens) {
      bySong.set(key, { trackId: track.trackId, title: track.title, listens: count.listens, listeners: count.listeners });
    }
  }
  const tracks = [...bySong.values()]
    .sort((a, b) => b.listens - a.listens || (b.listeners ?? 0) - (a.listeners ?? 0) || a.title.localeCompare(b.title))
    .slice(0, limit)
    .map(({ trackId, listens, listeners }) => ({ trackId, listens, listeners }));
  return { source: tracks.length ? 'listenbrainz' : null, tracks };
}

export { popularTracksAvailable } from '../../shared/metadataProviders';
