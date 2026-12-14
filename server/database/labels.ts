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
}

/** A label with the size of its catalogue in the library; null when there is no such label. */
export async function getLabelSummary(labelId: string): Promise<LabelSummary | null> {
  if (!UUID_RE.test(labelId)) return null;
  const db = await initDB();
  const { rows } = await db.query<{ id: string; name: string; tracks: string; releases: string }>(`
    SELECT l.id, l.name, count(m.id) AS tracks, count(DISTINCT m.album_id) AS releases
    FROM labels l LEFT JOIN (${LABEL_MEMBERSHIP_SQL}) m ON true
    WHERE l.id = $1::uuid
    GROUP BY l.id, l.name`, [labelId]);
  const row = rows[0];
  return row ? { id: row.id, name: row.name, tracks: Number(row.tracks), releases: Number(row.releases) } : null;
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
