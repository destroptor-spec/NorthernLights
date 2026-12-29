import os from 'os';
import type { Pool } from 'pg';
import { isShuttingDown } from '../shutdown';

// The similarity searches (Rays' "Sounds close to", Infinity, radio) read an
// index over every track's embedding. After a restart its parts come from disk
// the first time each is needed: 32 ms a search on 36,000 tracks, against under
// 1 ms from memory. Reading the index once after start puts it in the operating
// system's file cache, which gives the memory back when something needs it.
//
// PostgreSQL reads its own file (pg_read_binary_file) and answers only the
// length, so nothing crosses the connection and no extension is needed (a
// pg_prewarm in the schema would have to exist wherever an export is restored).

export const SOUND_INDEX = 'track_features_embedding_idx';
/** Read per query: small enough to stop between two on shutdown and to stay out of other queries' way. */
const CHUNK_BYTES = 8 * 1024 * 1024;
/** PostgreSQL splits a relation into files of this size: "25955", "25955.1", … */
const SEGMENT_BYTES = 1024 * 1024 * 1024;

export type WarmupResult =
  | { outcome: 'read'; bytes: number }
  | { outcome: 'no-index' | 'low-memory' | 'not-allowed' | 'stopped' };

/**
 * Reads the sound index into the file cache of the database's machine. Skipped
 * when it would take over half of the memory free here (the database's own
 * machine, in the Compose bundle and a checkout), and when the database user
 * may not read server files, as on most hosted databases.
 */
export async function warmSoundIndex(
  db: Pick<Pool, 'query'>, freeMemory: () => number = os.freemem, stopped: () => boolean = isShuttingDown,
): Promise<WarmupResult> {
  const { rows: [index] } = await db.query(`
    SELECT pg_relation_filepath(c.oid) AS file, pg_relation_size(c.oid)::float8 AS bytes,
           has_function_privilege('pg_read_binary_file(text, bigint, bigint, boolean)', 'EXECUTE') AS allowed
    FROM pg_class c WHERE c.oid = to_regclass($1)`, [SOUND_INDEX]);
  if (!index?.file || !(index.bytes > 0)) return { outcome: 'no-index' };
  if (!index.allowed) return { outcome: 'not-allowed' };
  if (index.bytes > freeMemory() / 2) return { outcome: 'low-memory' };

  let bytes = 0;
  for (let offset = 0; offset < index.bytes; offset += CHUNK_BYTES) {
    if (stopped()) return { outcome: 'stopped' };
    const segment = Math.floor(offset / SEGMENT_BYTES);
    // missing_ok: the index can be rebuilt, under another file name, while this runs.
    const { rows: [chunk] } = await db.query(
      'SELECT length(pg_read_binary_file($1, $2::bigint, $3::bigint, true)) AS bytes',
      [segment ? `${index.file}.${segment}` : index.file, offset % SEGMENT_BYTES, CHUNK_BYTES]);
    bytes += chunk?.bytes ?? 0;
  }
  return { outcome: 'read', bytes };
}

/** After start, in the background. Never a reason for anything else to fail. */
export async function startSoundIndexWarmup(db: Pick<Pool, 'query'>): Promise<void> {
  const started = Date.now();
  const result = await warmSoundIndex(db);
  if (result.outcome === 'read') {
    console.log(`[Sound index] Read into memory: ${Math.round(result.bytes / 1024 / 1024)} MB in ${Date.now() - started} ms.`);
  } else if (result.outcome === 'low-memory') {
    console.log('[Sound index] Not read into memory: too little is free. The first similarity searches read it from disk.');
  }
}
