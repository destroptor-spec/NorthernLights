import { initDB } from './index';

// Record labels (docs/record-labels.md): what the files say a label released.
// LABEL_MEMBERSHIP_SQL is the one membership rule every label read builds on:
// a track belongs to a label when one of its label credits is that label
// (publisher credits and placeholders never count).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tracks ($1 = label id) of a label, as `tracks t`. */
export const LABEL_MEMBERSHIP_SQL = `
  SELECT t.* FROM tracks t
  WHERE EXISTS (SELECT 1 FROM track_label_credits c WHERE c.track_id = t.id AND c.label_id = $1::uuid)`;

export interface LabelSummary {
  id: string;
  name: string;
  tracks: number;
  /** Distinct releases (albums); a compilation counts once. */
  releases: number;
  /** Performers on its tracks (Various Artists aside). */
  artists: number;
  /** Cover of its newest release that has one, for the page's hero. */
  artworkId: string | null;
}

/** A label with the size of its catalogue in the library; null when there is no such label. */
export async function getLabelSummary(labelId: string): Promise<LabelSummary | null> {
  if (!UUID_RE.test(labelId)) return null;
  const db = await initDB();
  const { rows } = await db.query<{ id: string; name: string; tracks: string; releases: string; artists: string; art_hash: string | null }>(`
    WITH m AS (${LABEL_MEMBERSHIP_SQL})
    SELECT l.id, l.name,
           (SELECT count(*) FROM m) AS tracks,
           (SELECT count(DISTINCT m.album_id) FROM m) AS releases,
           (SELECT count(DISTINCT m.artist_id) FROM m JOIN artists a ON a.id = m.artist_id
             WHERE COALESCE(a.is_va_pseudo, FALSE) = FALSE) AS artists,
           (SELECT m.art_hash FROM m WHERE COALESCE(m.art_hash, '') <> ''
             ORDER BY COALESCE(m.release_date, m.original_date, m.year::text) DESC NULLS LAST,
                      m.album_id, m.track_number NULLS LAST, m.id
             LIMIT 1) AS art_hash
    FROM labels l WHERE l.id = $1::uuid`, [labelId]);
  const row = rows[0];
  return row ? {
    id: row.id, name: row.name, tracks: Number(row.tracks), releases: Number(row.releases),
    artists: Number(row.artists), artworkId: row.art_hash ?? null,
  } : null;
}

/**
 * Every track of a label, in catalogue order: newest release first, then by
 * release, disc and track. For Play, Shuffle and radio seeds.
 */
export async function getLabelTrackIds(labelId: string): Promise<string[]> {
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string }>(`
    SELECT m.id FROM (${LABEL_MEMBERSHIP_SQL}) m
    ORDER BY COALESCE(m.release_date, m.original_date, m.year::text) DESC NULLS LAST,
             m.album_id, m.disc_number NULLS FIRST, m.track_number NULLS LAST, m.id`, [labelId]);
  return rows.map((row) => row.id);
}

export interface TrackLabel {
  trackId: string;
  labelId: string;
  name: string;
  catalogNumber: string | null;
}

/** The labels of these tracks, in the order their files name them. */
export async function getTrackLabels(trackIds: string[]): Promise<TrackLabel[]> {
  if (!trackIds.length) return [];
  const db = await initDB();
  const { rows } = await db.query<{ track_id: string; label_id: string; name: string; catalog_number: string | null }>(`
    SELECT c.track_id, c.label_id, l.name, c.catalog_number
    FROM track_label_credits c JOIN labels l ON l.id = c.label_id
    WHERE c.track_id = ANY($1::text[])
    ORDER BY c.track_id, c.position`, [trackIds]);
  return rows.map((row) => ({ trackId: row.track_id, labelId: row.label_id, name: row.name, catalogNumber: row.catalog_number }));
}

export interface LabelRef { id: string; name: string }

/**
 * The labels of an album: every label its tracks credit, the one on most of
 * its tracks first (a co-release names several).
 */
export async function getAlbumLabels(albumId: string): Promise<LabelRef[]> {
  if (!UUID_RE.test(albumId)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string; name: string }>(`
    SELECT l.id, l.name
    FROM tracks t JOIN track_label_credits c ON c.track_id = t.id JOIN labels l ON l.id = c.label_id
    WHERE t.album_id = $1::uuid
    GROUP BY l.id, l.name
    ORDER BY count(*) DESC, min(c.position), l.name`, [albumId]);
  return rows.map((row) => ({ id: row.id, name: row.name }));
}

/** A label's releases, newest first: each album with how many of its tracks are on the label. */
export async function listLabelReleaseRows(labelId: string, offset: number, limit: number) {
  if (!UUID_RE.test(labelId)) return { rows: [], hasMore: false };
  const db = await initDB();
  const { rows } = await db.query<{ album_id: string; tracks: number }>(`
    SELECT m.album_id, count(*)::int AS tracks
    FROM (${LABEL_MEMBERSHIP_SQL}) m JOIN albums a ON a.id = m.album_id
    GROUP BY m.album_id, a.title
    ORDER BY max(COALESCE(m.release_date, m.original_date, m.year::text)) DESC NULLS LAST, a.title, m.album_id
    LIMIT $2 OFFSET $3`, [labelId, limit + 1, offset]);
  return {
    rows: rows.slice(0, limit).map((row) => ({ albumId: String(row.album_id), tracks: row.tracks })),
    hasMore: rows.length > limit,
  };
}

/** The performers on a label's tracks, by how many of its releases they're on (Various Artists aside). */
export async function listLabelArtistRows(labelId: string, offset: number, limit: number) {
  if (!UUID_RE.test(labelId)) return { rows: [], hasMore: false };
  const db = await initDB();
  const { rows } = await db.query<{ artist_id: string; releases: number; tracks: number }>(`
    SELECT m.artist_id, count(DISTINCT COALESCE(m.album_id::text, m.id))::int AS releases, count(*)::int AS tracks
    FROM (${LABEL_MEMBERSHIP_SQL}) m JOIN artists a ON a.id = m.artist_id
    WHERE COALESCE(a.is_va_pseudo, FALSE) = FALSE
    GROUP BY m.artist_id, a.name
    ORDER BY releases DESC, tracks DESC, a.name, m.artist_id
    LIMIT $2 OFFSET $3`, [labelId, limit + 1, offset]);
  return {
    rows: rows.slice(0, limit).map((row) => ({ artistId: String(row.artist_id), releases: row.releases, tracks: row.tracks })),
    hasMore: rows.length > limit,
  };
}

/**
 * What Play and Shuffle queue: the label's tracks in catalogue order, or a
 * random sample of the whole catalogue; at most `limit`.
 */
export async function getLabelQueueTrackIds(labelId: string, shuffle: boolean, limit: number): Promise<string[]> {
  if (!shuffle) return (await getLabelTrackIds(labelId)).slice(0, limit);
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string }>(
    `SELECT m.id FROM (${LABEL_MEMBERSHIP_SQL}) m ORDER BY random() LIMIT $2`, [labelId, limit]);
  return rows.map((row) => row.id);
}

export interface LabelPopularCandidate {
  trackId: string;
  title: string;
  artistId: string | null;
  recordingMbid: string | null;
}

/**
 * A label's tracks for "Popular in your library", the version to show first:
 * the one on an album of its own over a compilation, then the earliest release.
 */
export async function getLabelPopularCandidates(labelId: string, limit: number): Promise<LabelPopularCandidate[]> {
  if (!UUID_RE.test(labelId)) return [];
  const db = await initDB();
  const { rows } = await db.query<{ id: string; title: string | null; artist_id: string | null; mb_recording_id: string | null }>(`
    SELECT m.id, m.title, m.artist_id, m.mb_recording_id
    FROM (${LABEL_MEMBERSHIP_SQL}) m LEFT JOIN albums a ON a.id = m.album_id
    ORDER BY COALESCE(a.is_compilation, FALSE),
             COALESCE(m.original_date, m.release_date, m.year::text) NULLS LAST, m.id
    LIMIT $2`, [labelId, limit]);
  return rows
    .filter((row) => row.title?.trim())
    .map((row) => ({
      trackId: row.id,
      title: row.title!.trim(),
      artistId: row.artist_id,
      recordingMbid: row.mb_recording_id && UUID_RE.test(row.mb_recording_id.trim()) ? row.mb_recording_id.trim().toLowerCase() : null,
    }));
}
