import { initDB } from '../database';
import { getArtistTopTracks, type ArtistTopTrack } from './metadata';
import { getMetadataProviderPriority } from './metadata/providerPriority';
import { lastFmProFeaturesAvailable } from './lastfmPlan.service';
import { lbArtistPopularity, lbRecordingPopularity, LB_POPULARITY_BATCH } from './metadata/providers/listenbrainz';
import { normalizePopularTitle, normalizePopularTitleLoose } from '../../shared/popularTitle';
import { rankByPopularity } from '../../shared/popularity';
import { getLabelPopularCandidates, type LabelFilter, type LabelPopularCandidate } from '../database/labels';

/**
 * "Popular in your library" on artist and label pages: the library's songs,
 * ranked as shared/popularity.ts defines (the share of the artist's listeners
 * who played the song, weighted by the artist's size), with the counts of the
 * first provider on the admin's "Popular tracks" list that has any
 * (Settings → Metadata → Overview).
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
 * tracks, their collaborations' tracks ("Macklemore & Ryan Lewis" for Ryan
 * Lewis, database/artistCollabs.ts) and the ones whose credits name them.
 */
export async function artistLibraryTracks(name: string, artistId?: string | null): Promise<LibraryTrack[]> {
  const db = await initDB();
  const id = artistId && UUID_RE.test(artistId) ? artistId : null;
  // Two halves so each uses its index (artist_id; the credit string's trigrams):
  // an OR across them scans every track (94 ms vs 9 ms on prod's 34k tracks).
  const { rows } = await db.query<{ title: string | null; mb_recording_id: string | null }>(`
    WITH named AS (
      SELECT a.id FROM artists a
       WHERE ($1::uuid IS NOT NULL AND a.id = $1::uuid)
          OR ($1::uuid IS NULL AND lower(a.name) = lower($2))),
    artist AS (
      SELECT id FROM named
      UNION SELECT m.collab_id FROM artist_collab_members m WHERE m.member_id IN (SELECT id FROM named))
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
  // One artist: most listeners first.
  const songs = [...bySong.values()].map((song) => ({ ...song, plays: song.listens, artistKey: 'artist' }));
  return rankByPopularity(songs, 'listenbrainz')
    .slice(0, limit)
    .map((song) => ({
      name: song.title,
      playcount: String(song.listens),
      listeners: song.listeners === null ? undefined : String(song.listeners),
      mbid: song.mbid,
    }));
}

const countOf = (value?: string): number | null => {
  const n = value ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** Last.fm's top tracks for one artist, ranked as everywhere else: most listeners first. */
function rankLastFmTopTracks(tracks: ArtistTopTrack[]): ArtistTopTrack[] {
  const items = tracks.map((track) => ({ track, title: track.name, artistKey: 'artist', listeners: countOf(track.listeners), plays: countOf(track.playcount) }));
  return rankByPopularity(items, 'lastfm').map((item) => item.track);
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
        const tracks = rankLastFmTopTracks(await getArtistTopTracks(name, limit));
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

/** Candidates looked at per label: three ListenBrainz requests at most, the first time. */
const LABEL_MAX_RECORDINGS = 3 * LB_POPULARITY_BATCH;
/** Last.fm is asked per artist: the label's artists with the most tracks, this many. */
const LABEL_LASTFM_ARTISTS = 30;
const LABEL_LASTFM_TOP_TRACKS = 50;
const ARTIST_COUNTS_FRESH_MS = 30 * 24 * 3_600_000;

export interface LabelPopularTrack { trackId: string; listens: number; listeners: number | null }
export interface LabelPopularTracks { source: PopularTracksSource | null; tracks: LabelPopularTrack[] }

interface Counted extends LabelPopularCandidate { artistKey: string; listeners: number | null; plays: number | null }

const artistKeyOf = (track: LabelPopularCandidate) => track.artistId ?? `name:${(track.artistName ?? '').toLowerCase()}`;

/** One version of each song: the one with the most listeners (candidates come preferred version first). */
function oneVersionEach(items: Counted[]): Counted[] {
  const bySong = new Map<string, Counted>();
  for (const item of items) {
    const key = `${item.artistKey}|${normalizePopularTitle(item.title)}`;
    const best = bySong.get(key);
    if (!best || (item.listeners ?? 0) > (best.listeners ?? 0)) bySong.set(key, item);
  }
  return [...bySong.values()];
}

/** A label's songs per artist before the next artist's turn: one big act shouldn't fill the list. */
const LABEL_SONGS_PER_ARTIST = 3;

/**
 * The first `limit` ranked songs, at most three per artist while other
 * artists have songs left; with too few artists, each gets a fourth, then a
 * fifth, and so on. Shown in rank order.
 */
function fewPerArtist(ranked: Counted[], limit: number): Counted[] {
  const seen = new Map<string, number>();
  const tiered = ranked.map((item, rank) => {
    const nth = seen.get(item.artistKey) ?? 0;
    seen.set(item.artistKey, nth + 1);
    return { item, rank, tier: Math.max(0, nth - (LABEL_SONGS_PER_ARTIST - 1)) };
  });
  return tiered
    .sort((a, b) => a.tier - b.tier || a.rank - b.rank)
    .slice(0, limit)
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.item);
}

/** ListenBrainz's listener counts for whole artists: stored ones younger than 30 days, the rest asked (one request per 1,000). */
async function artistListenerCounts(mbids: string[]): Promise<Map<string, number | null>> {
  const db = await initDB();
  const counts = new Map<string, number | null>();
  if (!mbids.length) return counts;
  const { rows } = await db.query<{ artist_mbid: string; listeners: number | null; fresh: boolean }>(
    `SELECT artist_mbid, listeners, fetched_at > NOW() - make_interval(secs => $2) AS fresh
       FROM artist_popularity WHERE artist_mbid = ANY($1::text[])`, [mbids, ARTIST_COUNTS_FRESH_MS / 1000]);
  const stale: string[] = [];
  for (const row of rows) counts.set(row.artist_mbid, row.listeners);
  for (const mbid of mbids) if (!rows.some((row) => row.artist_mbid === mbid && row.fresh)) stale.push(mbid);
  for (let i = 0; i < stale.length; i += LB_POPULARITY_BATCH) {
    const batch = stale.slice(i, i + LB_POPULARITY_BATCH);
    try {
      const found = new Map((await lbArtistPopularity(batch)).map((row) => [row.artistMbid, row]));
      const values = batch.map((mbid) => found.get(mbid) ?? { artistMbid: mbid, listens: null, listeners: null });
      for (const row of values) counts.set(row.artistMbid, row.listeners);
      await db.query(`
        INSERT INTO artist_popularity (artist_mbid, listens, listeners, fetched_at)
        SELECT v.artist_mbid, v.listens, v.listeners, NOW()
          FROM unnest($1::text[], $2::bigint[], $3::int[]) AS v(artist_mbid, listens, listeners)
        ON CONFLICT (artist_mbid) DO UPDATE
          SET listens = EXCLUDED.listens, listeners = EXCLUDED.listeners, fetched_at = EXCLUDED.fetched_at`,
      [values.map((v) => v.artistMbid), values.map((v) => v.listens), values.map((v) => v.listeners)]);
    } catch {
      // Without an artist's count its share is of its best track here: still ranked.
      break;
    }
  }
  return counts;
}

/** The label's songs with ListenBrainz's counts, each artist's audience from ListenBrainz too. */
async function labelListenBrainz(candidates: LabelPopularCandidate[]): Promise<Counted[]> {
  const mbids = [...new Set(candidates.map((t) => t.recordingMbid).filter((m): m is string => !!m))].slice(0, LABEL_MAX_RECORDINGS);
  if (!mbids.length) return [];
  const counts = await recordingCounts(mbids, LABEL_MAX_RECORDINGS);
  const items: Counted[] = [];
  for (const track of candidates) {
    const count = track.recordingMbid ? counts.get(track.recordingMbid) : undefined;
    if (!count?.listens && !count?.listeners) continue;
    items.push({ ...track, artistKey: artistKeyOf(track), listeners: count.listeners, plays: count.listens });
  }
  return items;
}

/**
 * The label's songs with Last.fm's counts: the top tracks of its artists with
 * the most tracks (one request per artist, kept 30 days), matched by title.
 */
async function labelLastFm(candidates: LabelPopularCandidate[]): Promise<Counted[]> {
  const byArtist = new Map<string, LabelPopularCandidate[]>();
  for (const track of candidates) {
    if (!track.artistName) continue;
    const key = artistKeyOf(track);
    byArtist.set(key, [...(byArtist.get(key) ?? []), track]);
  }
  const artists = [...byArtist.values()].sort((a, b) => b.length - a.length).slice(0, LABEL_LASTFM_ARTISTS);
  const answers = await Promise.allSettled(artists.map((tracks) =>
    getArtistTopTracks(tracks[0].artistName!, LABEL_LASTFM_TOP_TRACKS, { maxAgeMs: ARTIST_COUNTS_FRESH_MS })));
  if (answers.length && answers.every((answer) => answer.status === 'rejected')) throw (answers[0] as PromiseRejectedResult).reason;
  const items: Counted[] = [];
  answers.forEach((answer, i) => {
    if (answer.status !== 'fulfilled') return;
    const byTitle = new Map<string, ArtistTopTrack>();
    for (const top of answer.value) {
      for (const key of [normalizePopularTitle(top.name), normalizePopularTitleLoose(top.name)]) {
        if (key && !byTitle.has(key)) byTitle.set(key, top);
      }
    }
    for (const track of artists[i]) {
      const top = byTitle.get(normalizePopularTitle(track.title)) ?? byTitle.get(normalizePopularTitleLoose(track.title));
      if (!top) continue;
      items.push({ ...track, artistKey: artistKeyOf(track), listeners: countOf(top.listeners), plays: countOf(top.playcount) });
    }
  });
  return items;
}

/**
 * "Popular in your library" on a label page: the label's songs ranked as on
 * artist pages (shared/popularity.ts), so a smaller artist's hit stands among
 * a big artist's songs. The providers on the admin's list are asked in order:
 * Last.fm by artist (it has no label charts), ListenBrainz by recording.
 */
export async function getLabelPopularTracks(labelId: string, options: { limit?: number; filter?: LabelFilter | null } = {}): Promise<LabelPopularTracks> {
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 10)));
  const order = (await getMetadataProviderPriority()).popularTracks;
  if (!order.length) return { source: null, tracks: [] };
  const candidates = await getLabelPopularCandidates(labelId, LABEL_MAX_RECORDINGS * 2, options.filter);
  if (!candidates.length) return { source: null, tracks: [] };

  let failure: unknown = null;
  for (const provider of order) {
    try {
      let items: Counted[] = [];
      let known = new Map<string, number | null>();
      if (provider === 'lastfm') {
        if (!(await lastFmProFeaturesAvailable())) continue;
        items = await labelLastFm(candidates);
        for (const track of candidates) if (track.artistListeners) known.set(artistKeyOf(track), track.artistListeners);
      } else if (provider === 'listenbrainz') {
        items = await labelListenBrainz(candidates);
        const mbidByKey = new Map(items.filter((t) => t.artistMbid).map((t) => [t.artistKey, t.artistMbid!]));
        const counts = await artistListenerCounts([...new Set(mbidByKey.values())]);
        known = new Map([...mbidByKey].map(([key, mbid]) => [key, counts.get(mbid) ?? null]));
      } else {
        continue;
      }
      const tracks = fewPerArtist(rankByPopularity(oneVersionEach(items), provider, known), limit)
        .map((item) => ({ trackId: item.trackId, listens: item.plays ?? 0, listeners: item.listeners }));
      if (tracks.length) return { source: provider, tracks };
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) throw failure;
  return { source: null, tracks: [] };
}

export { popularTracksAvailable } from '../../shared/metadataProviders';
