/** Reads and writes for the player's waveform (services/waveform.service.ts). */
import { initDB } from './index';

/** Current: made by this version, from the file as it is now. A row without peaks says the file can't be read. */
const CURRENT = `w.version = $1 AND w.file_mtime IS NOT DISTINCT FROM t.file_mtime`;

export interface WaveformRow {
  filePath: Buffer;
  fileMtime: number | null;
  /** There is an answer for this file, which may be that it has none. */
  current: boolean;
  peaks: Buffer | null;
}

/** The track's file and its stored waveform; null for no such track. */
export async function getStoredWaveform(trackId: string, version: number): Promise<WaveformRow | null> {
  const db = await initDB();
  const { rows: [row] } = await db.query(`
    SELECT t.path, t.file_mtime, COALESCE(${CURRENT}, false) AS current, w.peaks
    FROM tracks t LEFT JOIN track_waveforms w ON w.track_id = t.id
    WHERE t.id = $2`, [version, trackId]);
  if (!row) return null;
  return {
    filePath: Buffer.from(row.path, 'base64'),
    fileMtime: row.file_mtime == null ? null : Number(row.file_mtime),
    current: row.current,
    peaks: row.current ? row.peaks : null,
  };
}

/** Nothing happens when the track was removed meanwhile. */
export async function saveWaveform(
  trackId: string, version: number, fileMtime: number | null, waveform: { peaks: Buffer; levels: Buffer } | null,
): Promise<void> {
  const db = await initDB();
  await db.query(`
    INSERT INTO track_waveforms (track_id, peaks, levels, file_mtime, version)
    SELECT id, $2, $3, $4, $5 FROM tracks WHERE id = $1
    ON CONFLICT (track_id) DO UPDATE SET
      peaks = EXCLUDED.peaks, levels = EXCLUDED.levels, file_mtime = EXCLUDED.file_mtime,
      version = EXCLUDED.version, made_at = NOW()`,
  [trackId, waveform?.peaks ?? null, waveform?.levels ?? null, fileMtime, version]);
}

/** Tracks still to do, those played most recently first. */
export async function getTracksWithoutWaveform(version: number): Promise<string[]> {
  const db = await initDB();
  const { rows } = await db.query(`
    SELECT t.id FROM tracks t LEFT JOIN track_waveforms w ON w.track_id = t.id
    WHERE NOT COALESCE(${CURRENT}, false)
    ORDER BY t.last_played_at DESC NULLS LAST, t.id`, [version]);
  return rows.map((row: { id: string }) => row.id);
}
